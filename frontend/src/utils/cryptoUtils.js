
/**
 * E2EE Crypto Utilities using WebCrypto API
 * - ECDH (P-256) for Key Agreement
 * - AES-GCM (256-bit) for Authenticated Encryption
 */

/**
 * Generate an ECDH KeyPair for the user on their device.
 * Private key remains non-exportable where possible (though for demo we might need to store in IDB or local storage, ideally protected).
 */
export async function generateKeyPair() {
    const keyPair = await window.crypto.subtle.generateKey(
        {
            name: "ECDH",
            namedCurve: "P-256"
        },
        true, // extractable (needed to store locally or export public key)
        ["deriveKey"]
    );
    return keyPair;
}

/**
 * Export the Public Key to a JWK string to send to the server.
 */
export async function exportPublicKey(publicKey) {
    const exported = await window.crypto.subtle.exportKey("jwk", publicKey);
    return JSON.stringify(exported);
}

/**
 * Import a Public Key JWK string from the server.
 */
export async function importPublicKey(jwkString) {
    let jwk = jwkString;
    while (typeof jwk === 'string') {
        try {
            jwk = JSON.parse(jwk);
        } catch {
            break;
        }
    }
    return await window.crypto.subtle.importKey(
        "jwk",
        jwk,
        {
            name: "ECDH",
            namedCurve: "P-256"
        },
        true,
        []
    );
}

/**
 * Export Private Key to store locally (e.g. IndexedDB/LocalStorage).
 * In production this should ideally be wrapped/encrypted by a user password.
 */
export async function exportPrivateKey(privateKey) {
    const exported = await window.crypto.subtle.exportKey("jwk", privateKey);
    return JSON.stringify(exported);
}

/**
 * Import Private Key from local storage.
 */
export async function importPrivateKey(jwkString) {
    let jwk = jwkString;
    while (typeof jwk === 'string') {
        try {
            jwk = JSON.parse(jwk);
        } catch {
            break;
        }
    }
    return await window.crypto.subtle.importKey(
        "jwk",
        jwk,
        {
            name: "ECDH",
            namedCurve: "P-256"
        },
        true,
        ["deriveKey"]
    );
}

/**
 * Derive a shared AES-GCM secret using my Private Key + their Public Key.
 */
export async function deriveSharedSecret(myPrivateKey, theirPublicKey) {
    return await window.crypto.subtle.deriveKey(
        {
            name: "ECDH",
            public: theirPublicKey
        },
        myPrivateKey,
        {
            name: "AES-GCM",
            length: 256
        },
        false, // not exportable
        ["encrypt", "decrypt"]
    );
}

/**
 * Encrypt a plaintext string using the shared AES-GCM key.
 * Returns { ciphertext: Base64, iv: Base64 }
 */
export async function encryptMessage(text, sharedKey) {
    const enc = new TextEncoder();
    const encodedText = enc.encode(text);

    // Generate a random 96-bit IV for AES-GCM
    const iv = window.crypto.getRandomValues(new Uint8Array(12));

    const cipherBuffer = await window.crypto.subtle.encrypt(
        {
            name: "AES-GCM",
            iv: iv
        },
        sharedKey,
        encodedText
    );

    // Convert buffers to Base64
    const ciphertextBase64 = bufferToBase64(cipherBuffer);
    const ivBase64 = bufferToBase64(iv);

    return {
        ciphertext: ciphertextBase64,
        iv: ivBase64
    };
}

/**
 * Decrypt a Base64 ciphertext using the shared AES-GCM key and IV.
 */
export async function decryptMessage(ciphertextBase64, ivBase64, sharedKey) {
    const cipherBuffer = base64ToBuffer(ciphertextBase64);
    const iv = new Uint8Array(base64ToBuffer(ivBase64));

    try {
        const decryptedBuffer = await window.crypto.subtle.decrypt(
            {
                name: "AES-GCM",
                iv: iv
            },
            sharedKey,
            cipherBuffer
        );
        const dec = new TextDecoder();
        return dec.decode(decryptedBuffer);
    } catch (e) {
        console.error("Decryption failed. Signature mismatch or wrong key.", e);
        throw new Error("Unable to decrypt message");
    }
}

/**
 * Derive a 256-bit AES-GCM Key from a password and salt using PBKDF2
 */
export async function deriveBackupKey(password, salt) {
    const enc = new TextEncoder();
    const keyMaterial = await window.crypto.subtle.importKey(
        "raw",
        enc.encode(password),
        { name: "PBKDF2" },
        false,
        ["deriveBits", "deriveKey"]
    );
    return await window.crypto.subtle.deriveKey(
        {
            name: "PBKDF2",
            salt: enc.encode(salt), // usually the user's email for stability
            iterations: 100000,
            hash: "SHA-256"
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

// Helpers
export async function encryptKeyRingWithPassphrase(keyRingObj, passphrase) {
    if (!passphrase || typeof passphrase !== 'string' || passphrase.length < 6) {
        throw new Error('Sync passphrase must be at least 6 characters.');
    }
    const enc = new TextEncoder();
    const saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
    const ivBytes = window.crypto.getRandomValues(new Uint8Array(12));

    const keyMaterial = await window.crypto.subtle.importKey(
        "raw",
        enc.encode(passphrase),
        { name: "PBKDF2" },
        false,
        ["deriveKey"]
    );
    const aesKey = await window.crypto.subtle.deriveKey(
        {
            name: "PBKDF2",
            salt: saltBytes,
            iterations: 200000,
            hash: "SHA-256"
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt"]
    );

    const plaintextBytes = enc.encode(JSON.stringify(keyRingObj));
    const cipherBuf = await window.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: ivBytes },
        aesKey,
        plaintextBytes
    );

    return {
        encryptedKeyRing: JSON.stringify({
            v: 2,
            salt: bufferToBase64(saltBytes),
            ciphertext: bufferToBase64(cipherBuf)
        }),
        encryptedKeyRingIv: bufferToBase64(ivBytes)
    };
}

export async function decryptKeyRingWithPassphrase(encryptedKeyRingStr, ivBase64, passphrase) {
    if (!passphrase || typeof passphrase !== 'string') {
        throw new Error('Passphrase is required.');
    }
    const envelope = JSON.parse(encryptedKeyRingStr);
    if (!envelope || envelope.v !== 2 || !envelope.salt || !envelope.ciphertext) {
        throw new Error('Invalid or unsupported key sync format.');
    }

    const enc = new TextEncoder();
    const saltBytes = new Uint8Array(base64ToBuffer(envelope.salt));
    const ivBytes = new Uint8Array(base64ToBuffer(ivBase64));
    const cipherBuf = base64ToBuffer(envelope.ciphertext);

    const keyMaterial = await window.crypto.subtle.importKey(
        "raw",
        enc.encode(passphrase),
        { name: "PBKDF2" },
        false,
        ["deriveKey"]
    );
    const aesKey = await window.crypto.subtle.deriveKey(
        {
            name: "PBKDF2",
            salt: saltBytes,
            iterations: 200000,
            hash: "SHA-256"
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"]
    );

    try {
        const plainBuf = await window.crypto.subtle.decrypt(
            { name: "AES-GCM", iv: ivBytes },
            aesKey,
            cipherBuf
        );
        return JSON.parse(new TextDecoder().decode(plainBuf));
    } catch {
        throw new Error('Incorrect sync passphrase or corrupted bundle.');
    }
}

export function generateKeyId() {
    return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
}

export function bufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    const chunkSize = 0x8000; // 32KB chunks prevent call stack limit or loop slow-down
    for (let i = 0; i < len; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunkSize, len)));
    }
    return window.btoa(binary);
}

export function base64ToBuffer(base64) {
    const binary_string = window.atob(base64);
    const len = binary_string.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binary_string.charCodeAt(i);
    }
    return bytes.buffer;
}
