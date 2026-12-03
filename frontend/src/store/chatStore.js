import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useAuthStore } from './authStore';
import { useProjectStore } from './projectStore';
import { apiFetch } from '../utils/api';
import { getMessageDate } from '../utils/dateUtils';
import {
    importPublicKey,
    importPrivateKey,
    deriveSharedSecret,
    encryptMessage,
    decryptMessage,
} from '../utils/cryptoUtils';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000';

// In-memory cache of derived shared secrets per userId
const sharedSecretCache = new Map();
// Promise memoization cache to prevent Cache Stampede during parallel decryption mapping
const sharedSecretPromiseCache = new Map();

const recipientKeysMemoryCache = new Map();
const recipientKeysPromiseCache = new Map();
const importedPrivKeyCache = new Map();
const importedPubKeyCache = new Map();
const candidateSecretsCache = new Map();
const candidateSecretsPromiseCache = new Map();
const failedKeyPairCache = new Set();
const encryptingClientMessageIds = new Set();
let redecryptInFlightPromise = null;

async function getCachedPrivateKey(cacheKey, jwkStr) {
    if (!jwkStr) return null;
    const key = cacheKey || jwkStr;
    if (importedPrivKeyCache.has(key)) return importedPrivKeyCache.get(key);
    const priv = await importPrivateKey(jwkStr);
    importedPrivKeyCache.set(key, priv);
    return priv;
}

async function getCachedPublicKey(jwkStr) {
    if (!jwkStr) return null;
    if (importedPubKeyCache.has(jwkStr)) return importedPubKeyCache.get(jwkStr);
    const pub = await importPublicKey(jwkStr);
    importedPubKeyCache.set(jwkStr, pub);
    return pub;
}

export const invalidatePeerLatestSecret = (recipientId, newKeyId = null, newPublicKey = null) => {
    if (!recipientId) return;
    const prefix = `${recipientId}_`;
    for (const key of sharedSecretCache.keys()) {
        if (key.startsWith(prefix) && key.endsWith('_LATEST')) {
            sharedSecretCache.delete(key);
        }
    }
    for (const key of sharedSecretPromiseCache.keys()) {
        if (key.startsWith(prefix) && key.endsWith('_LATEST')) {
            sharedSecretPromiseCache.delete(key);
        }
    }
    candidateSecretsCache.delete(recipientId);
    for (const key of failedKeyPairCache) {
        if (key.startsWith(prefix)) failedKeyPairCache.delete(key);
    }

    if (newPublicKey) {
        const existing = recipientKeysMemoryCache.get(recipientId)?.data || { publicKeys: [] };
        const existingArr = Array.isArray(existing.publicKeys) ? existing.publicKeys.filter(k => k && k.keyId !== newKeyId) : [];
        if (newKeyId) {
            existingArr.push({ keyId: newKeyId, publicKey: newPublicKey, createdAt: new Date().toISOString() });
        }
        const updated = { publicKey: newPublicKey, publicKeys: existingArr };
        recipientKeysMemoryCache.set(recipientId, { data: updated, timestamp: Date.now() });
        try {
            localStorage.setItem(`e2ee_peer_keys_${recipientId}`, JSON.stringify(updated));
        } catch (e) {}
    } else {
        recipientKeysMemoryCache.delete(recipientId);
    }
};

export const clearUserEncryptionCache = (userId) => {
    if (userId) {
        sharedSecretCache.delete(userId);
        sharedSecretPromiseCache.delete(userId);
        recipientKeysMemoryCache.delete(userId);
        recipientKeysPromiseCache.delete(userId);
        candidateSecretsCache.delete(userId);
        candidateSecretsPromiseCache.delete(userId);
        for (const key of failedKeyPairCache) {
            if (key.startsWith(`${userId}_`)) failedKeyPairCache.delete(key);
        }
    } else {
        sharedSecretCache.clear();
        sharedSecretPromiseCache.clear();
        recipientKeysMemoryCache.clear();
        recipientKeysPromiseCache.clear();
        importedPrivKeyCache.clear();
        importedPubKeyCache.clear();
        candidateSecretsCache.clear();
        candidateSecretsPromiseCache.clear();
        failedKeyPairCache.clear();
    }
};

async function getRecipientKeysData(recipientId, forceRefresh = false) {
    if (!recipientId) return null;
    const cached = recipientKeysMemoryCache.get(recipientId);
    if (!forceRefresh && cached && (Date.now() - cached.timestamp < 15000)) {
        return cached.data;
    }

    // Deduplicate concurrent network requests so 30 messages never trigger 30 HTTP requests
    if (!forceRefresh && recipientKeysPromiseCache.has(recipientId)) {
        return recipientKeysPromiseCache.get(recipientId);
    }

    const fetchPromise = (async () => {
        try {
            const res = await apiFetch(`/api/auth/keys/${recipientId}`, { timeout: 12000 });
            if (res.ok) {
                const data = await res.json();
                const prevActivePub = cached?.data?.publicKey;
                const prevCount = cached?.data?.publicKeys?.length || 0;
                const keysChanged = (prevActivePub && data.publicKey && prevActivePub !== data.publicKey) ||
                    (Array.isArray(data.publicKeys) && data.publicKeys.length !== prevCount);
                recipientKeysMemoryCache.set(recipientId, { data, timestamp: Date.now() });
                if (forceRefresh || keysChanged) {
                    const prefix = `${recipientId}_`;
                    for (const key of sharedSecretCache.keys()) {
                        if (key.startsWith(prefix) && key.endsWith('_LATEST')) {
                            sharedSecretCache.delete(key);
                        }
                    }
                    for (const key of sharedSecretPromiseCache.keys()) {
                        if (key.startsWith(prefix) && key.endsWith('_LATEST')) {
                            sharedSecretPromiseCache.delete(key);
                        }
                    }
                    if (keysChanged) {
                        candidateSecretsCache.delete(recipientId);
                        for (const k of failedKeyPairCache) {
                            if (k.startsWith(prefix)) failedKeyPairCache.delete(k);
                        }
                    }
                }
                try {
                    localStorage.setItem(`e2ee_peer_keys_${recipientId}`, JSON.stringify(data));
                } catch (storageErr) {}
                return data;
            }
        } catch (e) {
            // Fall through to memory/localStorage cache
        } finally {
            recipientKeysPromiseCache.delete(recipientId);
        }

        if (cached?.data) return cached.data;
        try {
            const localRaw = localStorage.getItem(`e2ee_peer_keys_${recipientId}`);
            if (localRaw) {
                const localData = JSON.parse(localRaw);
                recipientKeysMemoryCache.set(recipientId, { data: localData, timestamp: Date.now() - 50000 });
                return localData;
            }
        } catch (e) {}
        return null;
    })();

    recipientKeysPromiseCache.set(recipientId, fetchPromise);
    return fetchPromise;
}

/**
 * Eagerly imports a recipient's public key and caches the derived shared secret.
 * This completely eliminates network waterfalls when rendering a chat for the first time.
 */
export const preloadPublicKey = async (recipientId, pubKeyJwk) => {
    if (!recipientId || !pubKeyJwk) return;
    if (sharedSecretCache.has(recipientId) || sharedSecretPromiseCache.has(recipientId)) return;

    // Safety fallback: wait for key init if not ready
    let myPrivateKey = useAuthStore.getState().myPrivateKey;
    if (!myPrivateKey) {
        try {
            const keys = await useAuthStore.getState()._initE2EEKeys();
            if (keys) myPrivateKey = keys.privateKey;
        } catch (e) { return; }
    }
    if (!myPrivateKey) return;

    try {
        const fetchPromise = (async () => {
            const recipientPublicKey = await importPublicKey(pubKeyJwk);
            const sharedKey = await deriveSharedSecret(myPrivateKey, recipientPublicKey);
            sharedSecretCache.set(recipientId, sharedKey);
            return sharedKey;
        })();
        sharedSecretPromiseCache.set(recipientId, fetchPromise);
        await fetchPromise;
    } catch (err) {
        console.warn('[E2EE] Background pre-warm failed for', recipientId);
    } finally {
        sharedSecretPromiseCache.delete(recipientId);
    }
};

/**
 * Fetch the recipient's public key from backend and derive a shared AES-GCM secret.
 * Returns the CryptoKey or null if E2EE is unavailable.
 */
async function getSharedSecret(recipientId, myRequiredKeyId = null, theirRequiredKeyId = null) {
    if (!recipientId) return null;

    // Cache key now securely isolates different version pairs
    const cacheKey = `${recipientId}_${myRequiredKeyId || 'leg'}_${theirRequiredKeyId || 'leg'}`;

    if (sharedSecretCache.has(cacheKey)) {
        const cachedSecret = sharedSecretCache.get(cacheKey);
        if (theirRequiredKeyId !== 'LATEST') {
            return cachedSecret;
        }
        // For LATEST encryption target, verify freshness (15s) and match against newest cached peer publicKey
        const memKeys = recipientKeysMemoryCache.get(recipientId);
        const isFresh = (Date.now() - (cachedSecret?._ts || 0) < 15000);
        const matchesLatestPub = !memKeys?.data?.publicKey || (memKeys.data.publicKey === cachedSecret?.theirPublicKey);
        if (isFresh && matchesLatestPub) {
            return cachedSecret;
        }
        sharedSecretCache.delete(cacheKey);
    }
    if (sharedSecretPromiseCache.has(cacheKey)) {
        return sharedSecretPromiseCache.get(cacheKey);
    }

    const fetchPromise = (async () => {
        try {
            return await Promise.race([
                (async () => {
                    const authState = useAuthStore.getState();
                    let myPrivateKey = null;

            // 1. Resolve My Private Key from Key Ring or Active State
            let myKeyRing = authState.myKeyRing;
            if (!myKeyRing) {
                const myId = authState.user?._id;
                if (myId) {
                    try {
                        const raw = localStorage.getItem(`e2ee_keys_${myId}`);
                        if (raw) myKeyRing = JSON.parse(raw);
                    } catch (e) {}
                }
            }

            if (myRequiredKeyId && myKeyRing?.keys?.[myRequiredKeyId]) {
                const jwkObj = myKeyRing.keys[myRequiredKeyId];
                myPrivateKey = await getCachedPrivateKey(myRequiredKeyId, jwkObj.privateKeyJwk);
            } else if (myRequiredKeyId === 'legacy') {
                const myId = authState.user?._id;
                const legacyPriv = localStorage.getItem(`e2ee_private_key_${myId}`) || localStorage.getItem('e2ee_private_key_jwk');
                if (legacyPriv) {
                    try { myPrivateKey = await getCachedPrivateKey('legacy_raw', legacyPriv); } catch (e) {}
                }
                if (!myPrivateKey && authState.myPrivateKey) {
                    myPrivateKey = authState.myPrivateKey;
                }
            }

            // Fallback: Use active private key if specific keyId was not found in local keyring
            if (!myPrivateKey) {
                if (!authState.myPrivateKey) {
                    await authState._initE2EEKeys();
                }
                myPrivateKey = useAuthStore.getState().myPrivateKey;
            }

            if (!myPrivateKey) {
                console.warn('[E2EE] No local private key available to derive secret');
                return null;
            }

            // 2. Fetch recipient Public Key Ring (deduplicated & cached)
            let data = await getRecipientKeysData(recipientId);
            if (!data) return null;

            let theirPublicKeyJwk = null;
            let resolvedTheirKeyId = null;

            if (theirRequiredKeyId === 'LATEST') {
                // Prefer user's active publicKey or newest entry
                if (data.publicKey) {
                    theirPublicKeyJwk = data.publicKey;
                    const matched = (data.publicKeys || []).find(k => k.publicKey === data.publicKey);
                    resolvedTheirKeyId = matched ? matched.keyId : (data.publicKeys?.[data.publicKeys.length - 1]?.keyId || 'legacy');
                } else if (data.publicKeys && data.publicKeys.length > 0) {
                    const latest = data.publicKeys[data.publicKeys.length - 1];
                    theirPublicKeyJwk = latest.publicKey;
                    resolvedTheirKeyId = latest.keyId;
                }
            } else if (theirRequiredKeyId && theirRequiredKeyId !== 'LATEST') {
                let found = data.publicKeys?.find(k => k.keyId === theirRequiredKeyId);
                if (!found) {
                    // Peer may have rotated/added a new keyId since last cache — force refresh once
                    const freshData = await getRecipientKeysData(recipientId, true);
                    if (freshData) {
                        data = freshData;
                        found = data.publicKeys?.find(k => k.keyId === theirRequiredKeyId);
                    }
                }
                if (found) {
                    theirPublicKeyJwk = found.publicKey;
                    resolvedTheirKeyId = found.keyId;
                }
            }

            // Fallback to active publicKey or any public key available
            if (!theirPublicKeyJwk && data.publicKey) {
                theirPublicKeyJwk = data.publicKey;
                resolvedTheirKeyId = 'legacy';
            } else if (!theirPublicKeyJwk && data.publicKeys && data.publicKeys.length > 0) {
                theirPublicKeyJwk = data.publicKeys[0].publicKey;
                resolvedTheirKeyId = data.publicKeys[0].keyId;
            }

            if (!theirPublicKeyJwk) return null;

            const recipientPublicKey = await getCachedPublicKey(theirPublicKeyJwk);
            const sharedKey = await deriveSharedSecret(myPrivateKey, recipientPublicKey);

            const resultObj = { sharedKey, theirKeyId: resolvedTheirKeyId, theirPublicKey: theirPublicKeyJwk, _ts: Date.now() };
            sharedSecretCache.set(cacheKey, resultObj);
            return resultObj;
                })(),
                new Promise(resolve => setTimeout(() => resolve(null), 10000))
            ]);
        } catch (err) {
            console.warn('[E2EE] Could not derive shared secret for', recipientId, err);
            return null;
        } finally {
            sharedSecretPromiseCache.delete(cacheKey);
        }
    })();

    sharedSecretPromiseCache.set(cacheKey, fetchPromise);
    return fetchPromise;
}

/**
 * Decrypt a single message object if it has encryptionVersion === 1.
 * ALWAYS returns a valid message — never throws or breaks the UI.
 * Uses the store's activeRecipientId as context (project messages have no receiver field).
 */
async function decryptSingleMessage(msg, activeRecipientId) {
    if (!msg) return msg;

    let decryptedMsg = { ...msg };
    const isEncryptedType = (type) => type === 'TEXT' || type === 'IMAGE' || type === 'VIDEO';
    const outerNeedsDecryption = ((msg.encryptionVersion === 1 || !!msg.iv) && isEncryptedType(msg.messageType) && !msg.deleted);
    const innerNeedsDecryption = (msg.replyTo && (msg.replyTo.encryptionVersion === 1 || !!msg.replyTo.iv) && isEncryptedType(msg.replyTo.messageType) && !msg.replyTo.deleted);

    if (!outerNeedsDecryption && !innerNeedsDecryption) {
        return decryptedMsg; // nothing to decrypt
    }

    try {
        const myId = useAuthStore.getState().user?._id?.toString();
        const senderId = typeof msg.sender === 'object' ? msg.sender?._id?.toString() : msg.sender?.toString();

        let recipientId = null;
        if (senderId && myId && senderId !== myId) {
            // For messages received from someone else, the peer whose public key is needed to derive the secret is ALWAYS senderId!
            recipientId = senderId;
        } else {
            // For messages sent by myself, the peer whose public key was used is the recipient (or other project member)
            recipientId = msg.receiver?.toString?.() || activeRecipientId || useChatStore.getState().activeRecipientId;
        }

        const msgProjectId = msg.projectId || (typeof msg.project === 'object' ? (msg.project._id || msg.project.id) : msg.project) || useChatStore.getState().currentProjectId;

        if (!recipientId && msgProjectId) {
            if (msg.replyTo) {
                const replySenderId = typeof msg.replyTo.sender === 'object' ? msg.replyTo.sender?._id?.toString() : msg.replyTo.sender?.toString();
                if (replySenderId && replySenderId !== myId) recipientId = replySenderId;
            }

            if (!recipientId) {
                try {
                    let projects = useProjectStore.getState().projects;
                    if (!projects || projects.length === 0) {
                        const cachedProjects = localStorage.getItem('project-store');
                        if (cachedProjects) {
                            try {
                                const parsed = JSON.parse(cachedProjects);
                                projects = parsed.state?.projects || [];
                            } catch (e) {}
                        }
                    }
                    const project = (projects || []).find(p => String(p._id || p.id) === String(msgProjectId));
                    if (project) {
                        const others = [project.admin, ...(project.collaborators || [])].filter(m => {
                            if (!m) return false;
                            const mId = (typeof m === 'object' ? (m._id || m.id) : m).toString();
                            return mId !== myId;
                        });
                        if (others.length > 0) {
                            recipientId = (typeof others[0] === 'object' ? (others[0]._id || others[0].id) : others[0]).toString();
                            useChatStore.getState().setActiveRecipientId(recipientId);
                        }
                    }
                } catch (e) {
                    console.warn('[E2EE] Could not check projectStore for recipientId fallback', e);
                }
            }

            if (!recipientId) {
                const cachedMsgs = useChatStore.getState().messagesCache[msgProjectId] || useChatStore.getState().messages || [];
                const otherMsg = cachedMsgs.find(m => {
                    const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                    return sId && sId !== myId;
                });
                if (otherMsg) {
                    recipientId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                    useChatStore.getState().setActiveRecipientId(recipientId);
                }
            }
        }

        if (!recipientId) return decryptedMsg;

        let myRequiredKeyId = null;
        let theirRequiredKeyId = null;

        if (senderId === myId) {
            myRequiredKeyId = msg.senderKeyId || null;
            theirRequiredKeyId = msg.recipientKeyId || null;
        } else {
            myRequiredKeyId = msg.recipientKeyId || null;
            theirRequiredKeyId = msg.senderKeyId || null;
        }

        const secretObj = await getSharedSecret(recipientId, myRequiredKeyId, theirRequiredKeyId);
        const sharedKey = secretObj ? secretObj.sharedKey : null;

        // Decrypt helper with self-healing fallback trials + instant negative cache for old missing keys
        const exactPairKey = (myRequiredKeyId && theirRequiredKeyId)
            ? `${recipientId}_${myRequiredKeyId}_${theirRequiredKeyId}`
            : null;

        const tryDecryptCipher = async (
            ciphertext,
            iv,
            targetSharedKey = sharedKey,
            targetExactPairKey = exactPairKey,
            targetMyKeyId = myRequiredKeyId,
            targetTheirKeyId = theirRequiredKeyId
        ) => {
            if (!ciphertext) return null;

            // Fast skip if this exact (recipientId, myKeyId, theirKeyId) pair was already exhaustively verified as unrecoverable
            if (targetExactPairKey && failedKeyPairCache.has(targetExactPairKey)) {
                return null;
            }

            // 1. Primary: Try with matching derived sharedKey
            if (targetSharedKey) {
                try {
                    return await decryptMessage(ciphertext, iv, targetSharedKey);
                } catch (e) {
                    // signature mismatch / wrong key, continue to fallbacks
                }
            }

            // 2. Fallback: Try with current active latest secret key
            try {
                const latestObj = await getSharedSecret(recipientId, null, 'LATEST');
                if (latestObj && latestObj.sharedKey && latestObj.sharedKey !== targetSharedKey) {
                    return await decryptMessage(ciphertext, iv, latestObj.sharedKey);
                }
            } catch (e) {}

            // 3. Fallback: Try with legacy secret key
            try {
                const legacyObj = await getSharedSecret(recipientId, 'legacy', 'legacy');
                if (legacyObj && legacyObj.sharedKey && legacyObj.sharedKey !== targetSharedKey) {
                    return await decryptMessage(ciphertext, iv, legacyObj.sharedKey);
                }
            } catch (e) {}

            // 4. Exhaustive Multi-Key Self-Healing (Deduplicated & Cached):
            // Derive all candidate (myPriv, theirPub) shared keys ONCE per recipient and reuse across all messages.
            try {
                let candidateList = candidateSecretsCache.get(recipientId);
                if (!candidateList) {
                    if (!candidateSecretsPromiseCache.has(recipientId)) {
                        const buildCandidatesPromise = (async () => {
                            try {
                                const auth = useAuthStore.getState();
                                const currentUserId = auth.user?._id?.toString();
                                let activeRing = auth.myKeyRing;
                                if (!activeRing && currentUserId) {
                                    try {
                                        const raw = localStorage.getItem(`e2ee_keys_${currentUserId}`);
                                        if (raw) activeRing = JSON.parse(raw);
                                    } catch (e) {}
                                }

                                // Gather unique candidate private keys on this device
                                const candPrivs = [];
                                const seenPrivIds = new Set();
                                if (auth.myPrivateKey) {
                                    const activeId = auth.myCurrentKeyId || 'active';
                                    seenPrivIds.add(activeId);
                                    candPrivs.push({ keyId: activeId, privKey: auth.myPrivateKey });
                                }

                                for (const [mKeyId, mKeyObj] of Object.entries(activeRing?.keys || {})) {
                                    if (!mKeyObj?.privateKeyJwk || seenPrivIds.has(mKeyId)) continue;
                                    try {
                                        const importedPriv = await getCachedPrivateKey(mKeyId, mKeyObj.privateKeyJwk);
                                        if (importedPriv) {
                                            seenPrivIds.add(mKeyId);
                                            candPrivs.push({ keyId: mKeyId, privKey: importedPriv });
                                        }
                                    } catch (e) {}
                                }

                                if (currentUserId && !seenPrivIds.has('legacy_raw')) {
                                    const legacyPrivStr = localStorage.getItem(`e2ee_private_key_${currentUserId}`) || localStorage.getItem('e2ee_private_key_jwk');
                                    if (legacyPrivStr) {
                                        try {
                                            const importedLeg = await getCachedPrivateKey('legacy_raw', legacyPrivStr);
                                            if (importedLeg) candPrivs.push({ keyId: 'legacy', privKey: importedLeg });
                                        } catch (e) {}
                                    }
                                }

                                const kData = await getRecipientKeysData(recipientId);
                                const derivedList = [];
                                if (kData) {
                                    let candPubs = (kData.publicKeys || []).slice();
                                    if (kData.publicKey && !candPubs.some(k => k.publicKey === kData.publicKey)) {
                                        candPubs.push({ keyId: 'active', publicKey: kData.publicKey });
                                    }

                                    // Pre-import unique public keys in parallel
                                    const importedPubEntries = await Promise.all(
                                        candPubs.filter(k => k?.publicKey).map(async (theirKeyObj) => {
                                            try {
                                                const candPub = await getCachedPublicKey(theirKeyObj.publicKey);
                                                return { theirKeyId: theirKeyObj.keyId, candPub };
                                            } catch (e) {
                                                return null;
                                            }
                                        })
                                    );

                                    for (const { keyId: mKeyId, privKey: candPriv } of candPrivs) {
                                        for (const pubEntry of importedPubEntries) {
                                            if (!pubEntry?.candPub) continue;
                                            try {
                                                const testSecret = await deriveSharedSecret(candPriv, pubEntry.candPub);
                                                if (testSecret) {
                                                    derivedList.push({
                                                        mKeyId,
                                                        theirKeyId: pubEntry.theirKeyId,
                                                        sharedKey: testSecret
                                                    });
                                                }
                                            } catch (e) {}
                                        }
                                    }
                                }
                                candidateSecretsCache.set(recipientId, derivedList);
                                return derivedList;
                            } finally {
                                candidateSecretsPromiseCache.delete(recipientId);
                            }
                        })();
                        candidateSecretsPromiseCache.set(recipientId, buildCandidatesPromise);
                    }
                    candidateList = await candidateSecretsPromiseCache.get(recipientId);
                }

                if (Array.isArray(candidateList)) {
                    for (const item of candidateList) {
                        try {
                            const decrypted = await decryptMessage(ciphertext, iv, item.sharedKey);
                            if (decrypted !== null && decrypted !== undefined) {
                                const winCacheKey = `${recipientId}_${item.mKeyId}_${item.theirKeyId}`;
                                sharedSecretCache.set(winCacheKey, { sharedKey: item.sharedKey, theirKeyId: item.theirKeyId });
                                const origKey = `${recipientId}_${targetMyKeyId || 'leg'}_${targetTheirKeyId || 'leg'}`;
                                sharedSecretCache.set(origKey, { sharedKey: item.sharedKey, theirKeyId: item.theirKeyId, _ts: Date.now() });
                                return decrypted;
                            }
                        } catch (decErr) {
                            // mismatch, continue
                        }
                    }
                }
            } catch (exErr) {
                console.warn('[E2EE] Exhaustive recovery attempt warning:', exErr);
            }

            if (targetExactPairKey) {
                failedKeyPairCache.add(targetExactPairKey);
            }
            return null;
        };

        // Decrypt outer message if needed
        if (outerNeedsDecryption) {
            const targetCipher = msg.originalCiphertext || msg.content;
            let decryptedPlaintext = await tryDecryptCipher(targetCipher, msg.iv);

            // Multi-device fallback: try extraEnvelopes if primary device key isn't on this browser
            if (decryptedPlaintext === null && Array.isArray(msg.extraEnvelopes) && msg.extraEnvelopes.length > 0) {
                for (const env of msg.extraEnvelopes) {
                    if (!env?.recipientKeyId || !env?.content || !env?.iv) continue;
                    try {
                        const envMyKeyId = senderId === myId ? (msg.senderKeyId || null) : env.recipientKeyId;
                        const envTheirKeyId = senderId === myId ? env.recipientKeyId : (msg.senderKeyId || null);
                        const envSecretObj = await getSharedSecret(recipientId, envMyKeyId, envTheirKeyId);
                        if (envSecretObj?.sharedKey) {
                            const plain = await decryptMessage(env.content, env.iv, envSecretObj.sharedKey);
                            if (plain !== null && plain !== undefined) {
                                decryptedPlaintext = plain;
                                break;
                            }
                        }
                    } catch (envErr) {}
                }
            }

            if (decryptedPlaintext !== null) {
                decryptedMsg.content = decryptedPlaintext;
                decryptedMsg.encryptionVersion = 0;
                decryptedMsg.iv = null;
                delete decryptedMsg.originalCiphertext;
                delete decryptedMsg.decryptionState;
                delete decryptedMsg.extraEnvelopes;
            } else {
                decryptedMsg.originalCiphertext = targetCipher;
                decryptedMsg.content = msg.messageType === 'IMAGE' 
                    ? '🔒 Encrypted image' 
                    : msg.messageType === 'VIDEO'
                    ? '🔒 Encrypted video'
                    : '🔒 Encrypted message';
                decryptedMsg.decryptionState = 'FAILED_ROTATED';
            }
        }

        // Decrypt inner reply if needed using its OWN senderKeyId/recipientKeyId pair
        if (innerNeedsDecryption) {
            const targetCipher = decryptedMsg.replyTo.originalCiphertext || decryptedMsg.replyTo.content;
            const replySenderId = typeof decryptedMsg.replyTo.sender === 'object' ? (decryptedMsg.replyTo.sender?._id || decryptedMsg.replyTo.sender?.id)?.toString() : decryptedMsg.replyTo.sender?.toString();
            let replyMyKeyId = null;
            let replyTheirKeyId = null;
            if (replySenderId && myId && replySenderId === myId) {
                replyMyKeyId = decryptedMsg.replyTo.senderKeyId || null;
                replyTheirKeyId = decryptedMsg.replyTo.recipientKeyId || null;
            } else {
                replyMyKeyId = decryptedMsg.replyTo.recipientKeyId || null;
                replyTheirKeyId = decryptedMsg.replyTo.senderKeyId || null;
            }
            let replySharedKey = sharedKey;
            if (replyMyKeyId || replyTheirKeyId) {
                const replySecret = await getSharedSecret(recipientId, replyMyKeyId, replyTheirKeyId);
                replySharedKey = replySecret ? replySecret.sharedKey : null;
            }
            const replyExactPairKey = (replyMyKeyId && replyTheirKeyId)
                ? `${recipientId}_${replyMyKeyId}_${replyTheirKeyId}`
                : null;
            const replyPlaintext = await tryDecryptCipher(targetCipher, decryptedMsg.replyTo.iv, replySharedKey, replyExactPairKey, replyMyKeyId, replyTheirKeyId);
            decryptedMsg.replyTo = {
                id: decryptedMsg.replyTo._id || decryptedMsg.replyTo.id,
                senderId: replySenderId,
                text: replyPlaintext !== null ? replyPlaintext : '🔒 Encrypted message',
                messageType: decryptedMsg.replyTo.messageType || 'TEXT'
            };
        } else if (decryptedMsg.replyTo) {
            decryptedMsg.replyTo = {
                id: decryptedMsg.replyTo._id || decryptedMsg.replyTo.id,
                senderId: typeof decryptedMsg.replyTo.sender === 'object' ? (decryptedMsg.replyTo.sender._id || decryptedMsg.replyTo.sender.id) : decryptedMsg.replyTo.sender,
                text: decryptedMsg.replyTo.content || decryptedMsg.replyTo.text,
                messageType: decryptedMsg.replyTo.messageType || 'TEXT'
            };
        }

        return decryptedMsg;
    } catch (err) {
        if (outerNeedsDecryption) {
            decryptedMsg.content = msg.messageType === 'IMAGE' 
                ? '🔒 Encrypted image' 
                : msg.messageType === 'VIDEO'
                ? '🔒 Encrypted video'
                : '🔒 Encrypted message';
            decryptedMsg.decryptionState = 'FAILED_CRYPTO';
        }
        if (innerNeedsDecryption) decryptedMsg.replyTo = {
            id: decryptedMsg.replyTo._id || decryptedMsg.replyTo.id,
            senderId: typeof decryptedMsg.replyTo.sender === 'object' ? (decryptedMsg.replyTo.sender._id || decryptedMsg.replyTo.sender.id) : decryptedMsg.replyTo.sender,
            text: '🔒 Encrypted message',
            messageType: decryptedMsg.replyTo.messageType || 'TEXT'
        };
        return decryptedMsg;
    }
}

// ─────────────────────────────────────────────────────────
// Message Reconciliation Engine
// ─────────────────────────────────────────────────────────
/**
 * Safely merges two message arrays guaranteeing no duplicates.
 * Prioritizes the incoming Server response but cleanly garbage-collects
 * local optimistic pending messages once their real _id arrives.
 */
function isEncryptedPlaceholder(m) {
    if (!m) return false;
    if (m.decryptionState === 'FAILED_ROTATED' || m.decryptionState === 'FAILED_CRYPTO') return true;
    if (m.originalCiphertext) return true;
    if (typeof m.content === 'string' && m.content.startsWith('🔒 Encrypted')) return true;
    return false;
}

function mergeMessages(existingMsgs = [], incomingMsgs = []) {
    const map = new Map();

    // Load existing messages 
    existingMsgs.forEach(m => {
        if (!m) return;
        const key = m._id && !m._id.toString().startsWith('msg-') ? m._id.toString() : (m.clientMessageId || m._id?.toString());
        if (key) map.set(key, m);
    });

    // Merge incoming messages safely without downgrading already-decrypted Chrome messages
    incomingMsgs.forEach(m => {
        if (!m) return;
        const key = m._id && !m._id.toString().startsWith('msg-') ? m._id.toString() : (m.clientMessageId || m._id?.toString());
        if (!key) return;

        // If the incoming message finally has a REAL database ID, purge any matching optimistic ghost key
        if (m.clientMessageId && m._id && !m._id.toString().startsWith('msg-')) {
            if (map.has(m.clientMessageId)) {
                const ghost = map.get(m.clientMessageId);
                if (ghost && !isEncryptedPlaceholder(ghost) && isEncryptedPlaceholder(m)) {
                    m = {
                        ...m,
                        content: ghost.content,
                        encryptionVersion: 0,
                        iv: null,
                        replyTo: ghost.replyTo || m.replyTo
                    };
                    delete m.originalCiphertext;
                    delete m.decryptionState;
                }
                map.delete(m.clientMessageId);
            }
        }

        const existing = map.get(key);
        if (existing) {
            const existingHasValidPlaintext = !isEncryptedPlaceholder(existing) && existing.content && existing.content !== '[Image attachment]';
            const incomingFailed = isEncryptedPlaceholder(m);

            if (existingHasValidPlaintext && incomingFailed) {
                // Never overwrite decrypted Chrome data with an encrypted placeholder if a fetch/timeout failed
                const preserved = {
                    ...m,
                    content: existing.content,
                    encryptionVersion: 0,
                    iv: null,
                    replyTo: existing.replyTo || m.replyTo
                };
                delete preserved.originalCiphertext;
                delete preserved.decryptionState;
                map.set(key, preserved);
                return;
            }
        }

        map.set(key, m); // Upsert
    });

    const result = Array.from(map.values());
    // Strict deterministic chronological sorting with ObjectId date fallback
    result.sort((a, b) => {
        const dateDiff = getMessageDate(a).getTime() - getMessageDate(b).getTime();
        if (dateDiff === 0) {
            if (!a._id || !b._id) return 0;
            return a._id.toString().localeCompare(b._id.toString());
        }
        return dateDiff;
    });

    return result;
}

// ─────────────────────────────────────────────────────────
// Zustand Store (Persisted)
// ─────────────────────────────────────────────────────────
export const useChatStore = create(
    persist(
        (set, get) => ({
            chats: [],
            messages: [],
            messagesCache: {}, // Local cache to prevent UI freeze: projectId -> messages array
            pendingMessages: [],
            isChatsLoading: false,
            isMessagesLoading: false,
            isMoreMessagesLoading: false,
            activeChat: null,
            currentProjectId: null,
            activeRecipientId: null, // E2EE: who we are chatting with (the OTHER user's ID)

            getChats: async () => {
                set({ isChatsLoading: true });
                try {
                    const res = await apiFetch('/api/chats');
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.message);
                    set({ chats: data });
                } catch (error) {
                    console.error(error);
                } finally {
                    set({ isChatsLoading: false });
                }
            },

            getMessages: async (userId) => {
                set({ isMessagesLoading: true });
                try {
                    const res = await apiFetch(`/api/chats/${userId}`);
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.message);
                    set({ messages: data });
                } catch (error) {
                    console.error(error);
                } finally {
                    set({ isMessagesLoading: false });
                }
            },

            getProjectMessages: async (projectId, force = false) => {
                const cached = get().messagesCache[projectId];

                // Scrub hanging SENDING states caused by page reloads dropping the pending queue.
                const pendingQueue = get().pendingMessages || [];
                if (cached) {
                    cached.forEach(m => {
                        if (m.status === 'SENDING' && !encryptingClientMessageIds.has(m.clientMessageId) && !pendingQueue.some(p => p.payload.clientMessageId === m.clientMessageId)) {
                            m.status = 'FAILED';
                        }
                    });
                }

                // Always display cached Chrome data immediately (never wipe decrypted messages!)
                if (cached && cached.length > 0 && !force) {
                    if (!get().activeRecipientId) {
                        const myId = useAuthStore.getState().user?._id?.toString();
                        const otherMsg = cached.find(m => {
                            const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                            return sId && sId !== myId;
                        });
                        if (otherMsg) {
                            const recId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                            set({ activeRecipientId: recId });
                        }
                    }
                    set({ isMessagesLoading: false, currentProjectId: projectId, messages: cached });

                    // Seamlessly sync any newer/missed messages and retry any undecrypted ones in background
                    get().syncMissedMessages(projectId);
                    if (cached.some(m => isEncryptedPlaceholder(m))) {
                        get().redecryptCurrentMessages();
                    }
                    return;
                }

                // Show persisted cache if available even during forced refresh
                set({
                    isMessagesLoading: !cached || cached.length === 0,
                    currentProjectId: projectId,
                    messages: cached || []
                });
                try {
                    const res = await apiFetch(`/api/chats/project/${projectId}`);
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.message);

                    let { activeRecipientId } = get();

                    // Robust extraction for activeRecipientId
                    if (!activeRecipientId) {
                        const myId = useAuthStore.getState().user?._id?.toString();
                        // 1. Scan incoming messages for other sender
                        const otherMsg = data.find(m => {
                            const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                            return sId && sId !== myId;
                        });
                        if (otherMsg) {
                            activeRecipientId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                            set({ activeRecipientId });
                        }

                        // 2. Fall back to projects list
                        if (!activeRecipientId) {
                            let projs = useProjectStore.getState().projects;
                            if (!projs || projs.length === 0) {
                                try {
                                    await useProjectStore.getState().fetchProjects();
                                    projs = useProjectStore.getState().projects;
                                } catch (e) {}
                            }
                            const proj = (projs || []).find(p => (p._id || p.id) === projectId);
                            if (proj) {
                                const others = [proj.admin, ...(proj.collaborators || [])].filter(m => {
                                    if (!m) return false;
                                    const mId = (typeof m === 'object' ? (m._id || m.id) : m).toString();
                                    return mId !== myId;
                                });
                                if (others.length > 0) {
                                    activeRecipientId = (typeof others[0] === 'object' ? (others[0]._id || others[0].id) : others[0]).toString();
                                    set({ activeRecipientId });
                                }
                            }
                        }
                    }

                    // Pre-warm local private key & single peer key fetch ONCE before batch decryption
                    await useAuthStore.getState()._initE2EEKeys();
                    if (activeRecipientId) {
                        await getRecipientKeysData(activeRecipientId, true);
                    }

                    // PARALLEL BATCH DECRYPTION: Resolves all E2EE messages including deep nested replyTos before DOM insertion
                    const decryptedMessages = await Promise.all(
                        data.map(msg => decryptSingleMessage(msg, activeRecipientId))
                    );

                    // Preserve pending optimistic messages that haven't sent yet
                    const currentMsgs = get().messagesCache[projectId] || (get().currentProjectId === projectId ? get().messages : []);
                    const pendingMsgs = currentMsgs.filter(m => m.status === 'SENDING' || m.status === 'FAILED');

                    // RECONCILIATION: Safely merge to guarantee we NEVER destroy newly arrived Socket.io messages or decrypted cache
                    const newMessages = mergeMessages(currentMsgs, [...decryptedMessages, ...pendingMsgs]);

                    set(state => ({
                        messages: state.currentProjectId === projectId ? newMessages : state.messages,
                        messagesCache: { ...state.messagesCache, [projectId]: newMessages },
                        isMessagesLoading: false
                    }));
                } catch (error) {
                    console.error(error);
                    set({ isMessagesLoading: false });
                }
            },

            redecryptCurrentMessages: async () => {
                if (redecryptInFlightPromise) return redecryptInFlightPromise;

                redecryptInFlightPromise = (async () => {
                    try {
                        const { messages, currentProjectId } = get();
                        if (!messages || messages.length === 0) return;

                        const hasPending = messages.some(m => isEncryptedPlaceholder(m));
                        if (!hasPending) return;

                        await useAuthStore.getState()._initE2EEKeys();
                        let { activeRecipientId } = get();
                        if (!activeRecipientId) {
                            const myId = useAuthStore.getState().user?._id?.toString();
                            const otherMsg = messages.find(m => {
                                const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                                return sId && sId !== myId;
                            });
                            if (otherMsg) {
                                activeRecipientId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                                set({ activeRecipientId });
                            }
                        }
                        if (activeRecipientId) {
                            await getRecipientKeysData(activeRecipientId);
                        }

                        console.log('[E2EE] Re-decrypting messages with local keys...');
                        const updated = await Promise.all(
                            messages.map(async (msg) => {
                                if (isEncryptedPlaceholder(msg) && (msg.originalCiphertext || (msg.encryptionVersion === 1 && msg.iv))) {
                                    const raw = {
                                        ...msg,
                                        content: msg.originalCiphertext || msg.content,
                                        encryptionVersion: 1
                                    };
                                    return await decryptSingleMessage(raw, activeRecipientId);
                                }
                                return msg;
                            })
                        );

                        set(state => ({
                            messages: state.currentProjectId === currentProjectId ? updated : state.messages,
                            messagesCache: currentProjectId ? { ...state.messagesCache, [currentProjectId]: updated } : state.messagesCache
                        }));
                    } finally {
                        redecryptInFlightPromise = null;
                    }
                })();

                return redecryptInFlightPromise;
            },

            loadMoreProjectMessages: async (projectId) => {
                const currentMessages = get().messagesCache[projectId] || get().messages;
                if (!currentMessages || currentMessages.length === 0) {
                    set({ isMoreMessagesLoading: false });
                    return { loadedCount: 0, hasMore: false };
                }

                const oldestMessage = currentMessages[0];
                const oldestMessageDate = getMessageDate(oldestMessage).toISOString();
                const rawOldestId = oldestMessage._id || oldestMessage.id;
                const isObjectId = rawOldestId && /^[0-9a-fA-F]{24}$/.test(String(rawOldestId));

                set({ isMoreMessagesLoading: true });
                try {
                    const url = isObjectId
                        ? `/api/chats/project/${projectId}?limit=40&before=${encodeURIComponent(oldestMessageDate)}&beforeId=${encodeURIComponent(String(rawOldestId))}`
                        : `/api/chats/project/${projectId}?limit=40&before=${encodeURIComponent(oldestMessageDate)}`;
                    const res = await apiFetch(url);
                    if (!res.ok) {
                        set({ isMoreMessagesLoading: false });
                        return { loadedCount: 0, hasMore: true };
                    }
                    const data = await res.json();

                    if (!Array.isArray(data) || data.length === 0) {
                        set({ isMoreMessagesLoading: false });
                        return { loadedCount: 0, hasMore: false };
                    }

                    let { activeRecipientId } = get();
                    const myId = useAuthStore.getState().user?._id?.toString();
                    if (!activeRecipientId) {
                        const otherMsg = data.find(m => {
                            const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                            return sId && sId !== myId;
                        });
                        if (otherMsg) {
                            activeRecipientId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                            set({ activeRecipientId });
                        }
                    }

                    if (!activeRecipientId && projectId) {
                        try {
                            const projs = useProjectStore.getState().projects || [];
                            const proj = projs.find(p => (p._id || p.id) === projectId);
                            if (proj) {
                                const others = [proj.admin, ...(proj.collaborators || [])].filter(m => {
                                    if (!m) return false;
                                    const mId = (typeof m === 'object' ? (m._id || m.id) : m).toString();
                                    return mId !== myId;
                                });
                                if (others.length > 0) {
                                    activeRecipientId = (typeof others[0] === 'object' ? (others[0]._id || others[0].id) : others[0]).toString();
                                    set({ activeRecipientId });
                                }
                            }
                        } catch (e) {}
                    }

                    await useAuthStore.getState()._initE2EEKeys();
                    if (activeRecipientId) {
                        await getRecipientKeysData(activeRecipientId);
                    }

                    const decryptedMessages = await Promise.all(
                        data.map(msg => decryptSingleMessage(msg, activeRecipientId))
                    );

                    set(state => {
                        const existingMsgs = state.messagesCache[projectId] || (state.currentProjectId === projectId ? state.messages : []);

                        // RECONCILIATION
                        const newMessages = mergeMessages(existingMsgs, decryptedMessages);

                        return {
                            messages: state.currentProjectId === projectId ? newMessages : state.messages,
                            messagesCache: { ...state.messagesCache, [projectId]: newMessages },
                            isMoreMessagesLoading: false
                        };
                    });

                    return { loadedCount: data.length, hasMore: data.length >= 40 };
                } catch (err) {
                    console.error("[Pagination]", err);
                    set({ isMoreMessagesLoading: false });
                    return { loadedCount: 0, hasMore: true };
                }
            },

            syncMissedMessages: async (projectId) => {
                try {
                    // Fetch the absolute newest 50 messages strictly to resolve any missing middle gaps
                    const res = await apiFetch(`/api/chats/project/${projectId}?limit=50`);
                    if (!res.ok) return;
                    const data = await res.json();
                    if (!data || data.length === 0) return;

                    let { activeRecipientId } = get();
                    const myId = useAuthStore.getState().user?._id?.toString();
                    if (!activeRecipientId) {
                        const otherMsg = data.find(m => {
                            const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                            return sId && sId !== myId;
                        });
                        if (otherMsg) {
                            activeRecipientId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                            set({ activeRecipientId });
                        }
                    }

                    if (!activeRecipientId && projectId) {
                        try {
                            let projs = useProjectStore.getState().projects;
                            if (!projs || projs.length === 0) {
                                try {
                                    await useProjectStore.getState().fetchProjects();
                                    projs = useProjectStore.getState().projects;
                                } catch (e) {}
                            }
                            const proj = (projs || []).find(p => String(p._id || p.id) === String(projectId));
                            if (proj) {
                                const others = [proj.admin, ...(proj.collaborators || [])].filter(m => {
                                    if (!m) return false;
                                    const mId = (typeof m === 'object' ? (m._id || m.id) : m).toString();
                                    return mId !== myId;
                                });
                                if (others.length > 0) {
                                    activeRecipientId = (typeof others[0] === 'object' ? (others[0]._id || others[0].id) : others[0]).toString();
                                    set({ activeRecipientId });
                                }
                            }
                        } catch (e) {}
                    }

                    await useAuthStore.getState()._initE2EEKeys();
                    if (activeRecipientId) {
                        await getRecipientKeysData(activeRecipientId, true);
                    }

                    const decryptedMessages = await Promise.all(
                        data.map(msg => decryptSingleMessage(msg, activeRecipientId))
                    );

                    set(state => {
                        const existingMsgs = state.messagesCache[projectId] || (state.currentProjectId === projectId ? state.messages : []);

                        // RECONCILIATION
                        let newMessages = mergeMessages(existingMsgs, decryptedMessages);

                        // Post-sync scrub: fail any SENDING messages not actively queued or encrypting
                        const pendingQ = state.pendingMessages || [];
                        newMessages.forEach(m => {
                            if (m.status === 'SENDING' && !encryptingClientMessageIds.has(m.clientMessageId) && !pendingQ.some(p => p.payload.clientMessageId === m.clientMessageId)) {
                                m.status = 'FAILED';
                            }
                        });

                        return {
                            messages: state.currentProjectId === projectId ? newMessages : state.messages,
                            messagesCache: { ...state.messagesCache, [projectId]: newMessages }
                        };
                    });
                } catch (err) {
                    console.error("[E2EE] Sync failed", err);
                }
            },

            recoverMessagesAction: async (projectId, limit = 100) => {
                try {
                    const res = await apiFetch(`/api/chats/project/${projectId}/recover?limit=${limit}`);
                    if (!res.ok) throw new Error("Recovery forbidden or failed.");
                    const data = await res.json();
                    if (!data || data.length === 0) return 0;

                    let { activeRecipientId } = get();
                    const myId = useAuthStore.getState().user?._id?.toString();
                    if (!activeRecipientId) {
                        const otherMsg = data.find(m => {
                            const sId = typeof m.sender === 'object' ? m.sender?._id?.toString() : m.sender?.toString();
                            return sId && sId !== myId;
                        });
                        if (otherMsg) {
                            activeRecipientId = typeof otherMsg.sender === 'object' ? otherMsg.sender?._id?.toString() : otherMsg.sender?.toString();
                            set({ activeRecipientId });
                        }
                    }

                    if (!activeRecipientId && projectId) {
                        try {
                            let projs = useProjectStore.getState().projects;
                            if (!projs || projs.length === 0) {
                                try {
                                    await useProjectStore.getState().fetchProjects();
                                    projs = useProjectStore.getState().projects;
                                } catch (e) {}
                            }
                            const proj = (projs || []).find(p => String(p._id || p.id) === String(projectId));
                            if (proj) {
                                const others = [proj.admin, ...(proj.collaborators || [])].filter(m => {
                                    if (!m) return false;
                                    const mId = (typeof m === 'object' ? (m._id || m.id) : m).toString();
                                    return mId !== myId;
                                });
                                if (others.length > 0) {
                                    activeRecipientId = (typeof others[0] === 'object' ? (others[0]._id || others[0].id) : others[0]).toString();
                                    set({ activeRecipientId });
                                }
                            }
                        } catch (e) {}
                    }

                    const decryptedMessages = await Promise.all(
                        data.map(msg => decryptSingleMessage(msg, activeRecipientId))
                    );

                    return new Promise((resolve) => {
                        set(state => {
                            const currentMsgs = state.messagesCache[projectId] || (state.currentProjectId === projectId ? state.messages : []);
                            let newMessages = [...currentMsgs];
                            let recoveredCount = 0;

                            decryptedMessages.forEach(dec => {
                                const existsId = newMessages.find(m => m._id === dec._id || (dec.clientMessageId && m.clientMessageId === dec.clientMessageId));
                                if (!existsId) {
                                    newMessages.push(dec);
                                    recoveredCount++;
                                }
                            });

                            if (recoveredCount > 0) {
                                newMessages.sort((a, b) => {
                                    const dateDiff = getMessageDate(a).getTime() - getMessageDate(b).getTime();
                                    if (dateDiff === 0) {
                                        if (!a._id || !b._id) return 0;
                                        return a._id.toString().localeCompare(b._id.toString());
                                    }
                                    return dateDiff;
                                });
                            }

                            resolve(recoveredCount);

                            return {
                                messages: state.currentProjectId === projectId ? newMessages : state.messages,
                                messagesCache: { ...state.messagesCache, [projectId]: newMessages }
                            };
                        });
                    });
                } catch (err) {
                    console.error("[Recovery] Failed to recover messages", err);
                    throw err;
                }
            },

            setActiveChat: (chat) => {
                set({ activeChat: chat });
            },

            retryMessage: async (clientMessageId, projectId) => {
                const targetMsg = get().messages.find(m => m.clientMessageId === clientMessageId);
                if (!targetMsg || targetMsg.status !== 'FAILED') return;

                // Immediately pivot UI to SENDING
                set(state => {
                    const newMsgs = state.messages.map(m => m.clientMessageId === clientMessageId ? { ...m, status: 'SENDING' } : m);
                    const newCache = { ...state.messagesCache };
                    newCache[projectId] = newMsgs;
                    return { messages: newMsgs, messagesCache: newCache };
                });

                try {
                    const replyToId = targetMsg.replyTo ? (targetMsg.replyTo.id || targetMsg.replyTo._id) : null;
                    set(state => {
                        const newMsgs = state.messages.filter(m => m.clientMessageId !== clientMessageId);
                        const newCache = { ...state.messagesCache };
                        newCache[projectId] = newMsgs;
                        return { messages: newMsgs, messagesCache: newCache };
                    });

                    await get().sendProjectMessage(projectId, targetMsg.content, replyToId, targetMsg.messageType || 'TEXT');
                } catch (err) {
                    console.error("Retry failed:", err);
                }
            },

            /**
             * Set which user we are encrypting for.
             * Call this when opening a project chat.
             */
            setActiveRecipientId: (userId) => {
                const newId = userId || null;
                if (get().activeRecipientId === newId) return; // Prevent infinite render / cache nuking loops

                set({ activeRecipientId: newId });
                // Pre-warm: eagerly derive shared secret so it's cached before messages need decrypting
                if (newId) getSharedSecret(newId);
            },

            sendMessage: async (receiverId, content, messageType = 'TEXT') => {
                const socket = useAuthStore.getState().socket;
                if (!socket) return;
                const currentUser = useAuthStore.getState().user;
                if (!currentUser) return;

                let finalContent = content;
                let iv = null;
                let encryptionVersion = 0;
                let senderKeyId = null;
                let recipientKeyId = null;

                try {
                    let myCurrentKeyId = useAuthStore.getState().myCurrentKeyId;
                    if (!myCurrentKeyId) {
                        await useAuthStore.getState()._initE2EEKeys();
                        myCurrentKeyId = useAuthStore.getState().myCurrentKeyId;
                    }
                    const secretObj = await getSharedSecret(receiverId, myCurrentKeyId, 'LATEST');
                    if (secretObj && secretObj.sharedKey) {
                        const encrypted = await encryptMessage(content, secretObj.sharedKey);
                        finalContent = encrypted.ciphertext;
                        iv = encrypted.iv;
                        encryptionVersion = 1;
                        senderKeyId = myCurrentKeyId || 'legacy';
                        recipientKeyId = secretObj.theirKeyId || 'legacy';
                    }
                } catch (e) {
                    console.warn('[E2EE] Direct message encryption fallback:', e);
                }

                socket.emit("send_message", {
                    senderId: currentUser._id,
                    receiverId,
                    content: finalContent,
                    iv,
                    encryptionVersion,
                    senderKeyId,
                    recipientKeyId,
                    messageType: messageType || 'TEXT'
                });
            },

            flushPendingMessages: (activeSocket) => {
                const { pendingMessages } = get();
                const sock = activeSocket || useAuthStore.getState().socket;
                if (!sock || !sock.connected || !pendingMessages || pendingMessages.length === 0) return;

                // Process pending messages sequentially
                pendingMessages.forEach(({ payload }) => {
                    sock.timeout(15000).emit("send_project_message", payload, (err, response) => {
                        if (err) {
                            console.warn("[Lifecycle] Flush timeout for message:", payload.clientMessageId);
                            set(state => {
                                const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== payload.clientMessageId);
                                const newMessages = state.messages.map(m => m.clientMessageId === payload.clientMessageId ? { ...m, status: 'FAILED' } : m);
                                const newCache = { ...state.messagesCache };
                                if (payload.projectId) newCache[payload.projectId] = newMessages;
                                return { pendingMessages: newPending, messages: newMessages, messagesCache: newCache };
                            });
                        } else if (response && response.status === 'ok') {
                            set(state => {
                                const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== payload.clientMessageId);
                                const newMessages = state.messages.map(m => {
                                    if (m.clientMessageId === payload.clientMessageId) return { ...m, _id: response.messageId, status: 'SENT' };
                                    return m;
                                });
                                const newCache = { ...state.messagesCache };
                                if (payload.projectId) newCache[payload.projectId] = newMessages;
                                return { pendingMessages: newPending, messages: newMessages, messagesCache: newCache };
                            });
                        } else {
                            set(state => {
                                const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== payload.clientMessageId);
                                const newMessages = state.messages.map(m => {
                                    if (m.clientMessageId === payload.clientMessageId) return { ...m, status: 'FAILED' };
                                    return m;
                                });
                                const newCache = { ...state.messagesCache };
                                if (payload.projectId) newCache[payload.projectId] = newMessages;
                                return { pendingMessages: newPending, messages: newMessages, messagesCache: newCache };
                            });
                        }
                    });
                });
            },

            sendProjectMessage: async (projectId, content, replyToId = null, messageType = 'TEXT', options = {}) => {
                return new Promise((resolve, reject) => {
                    const clientMessageId = `msg-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
                    const currentUser = useAuthStore.getState().user;
                    if (!currentUser) return reject(new Error("Not logged in"));

                    // 1. Instantly construct and push Optimistic UI WITHOUT waiting for encryption
                    const optimisticMsg = {
                        _id: clientMessageId,
                        clientMessageId,
                        sender: currentUser,
                        projectId,
                        content,
                        iv: null,
                        encryptionVersion: 0,
                        messageType,
                        status: 'SENDING',
                        createdAt: new Date().toISOString(),
                        selfDestructDuration: options.selfDestructDuration || 0,
                        expiresAt: options.selfDestructDuration ? new Date(Date.now() + options.selfDestructDuration * 1000).toISOString() : null,
                        viewOnce: Boolean(options.viewOnce),
                        viewed: false
                    };

                    if (replyToId) {
                        const replyMsg = get().messages.find(m => (m._id?.toString?.() || m._id) === (replyToId?.toString?.() || replyToId));
                        if (replyMsg) {
                            optimisticMsg.replyTo = {
                                id: replyMsg._id || replyMsg.id,
                                senderId: typeof replyMsg.sender === 'object' ? (replyMsg.sender._id || replyMsg.sender.id) : replyMsg.sender,
                                text: replyMsg.content || replyMsg.text,
                                messageType: replyMsg.messageType || 'TEXT'
                            };
                        }
                    }

                    // Inject synchronously to the UI cache so rendering is literally zero latency
                    encryptingClientMessageIds.add(clientMessageId);
                    set(state => {
                        const newMessages = [...state.messages, optimisticMsg];
                        return {
                            messages: newMessages,
                            messagesCache: { ...state.messagesCache, [projectId]: newMessages }
                        };
                    });

                    // 2. Process Crypto and Network payload with full safety wrapper
                    (async () => {
                        let finalContent = content;
                        let iv = null;
                        let encryptionVersion = 0;
                        let resolvedSenderKeyId = null;
                        let resolvedRecipientKeyId = null;
                        let extraEnvelopes = [];

                        try {
                            if ((messageType === 'TEXT' || messageType === 'IMAGE' || messageType === 'VIDEO') && content && typeof content === 'string') {
                                let { activeRecipientId } = get();

                                if (!activeRecipientId && projectId) {
                                    try {
                                        let projs = useProjectStore.getState().projects;
                                        if (!projs || projs.length === 0) {
                                            try {
                                                await useProjectStore.getState().fetchProjects();
                                                projs = useProjectStore.getState().projects;
                                            } catch (e) {}
                                        }
                                        const proj = (projs || []).find(p => String(p._id || p.id) === String(projectId));
                                        if (proj) {
                                            const myId = currentUser._id.toString();
                                            const others = [proj.admin, ...(proj.collaborators || [])].filter(m => {
                                                if (!m) return false;
                                                const mId = (typeof m === 'object' ? (m._id || m.id) : m).toString();
                                                return mId !== myId;
                                            });
                                            if (others.length > 0) {
                                                activeRecipientId = (typeof others[0] === 'object' ? (others[0]._id || others[0].id) : others[0]).toString();
                                                set({ activeRecipientId });
                                            }
                                        }
                                    } catch (e) {}
                                }

                                if (activeRecipientId) {
                                    try {
                                        let myCurrentKeyId = useAuthStore.getState().myCurrentKeyId;
                                        if (!myCurrentKeyId) {
                                            await useAuthStore.getState()._initE2EEKeys();
                                            myCurrentKeyId = useAuthStore.getState().myCurrentKeyId;
                                        }

                                        // Wrap encryption preparation with a 4s timeout so it never hangs
                                        const secretObj = await Promise.race([
                                            getSharedSecret(activeRecipientId, myCurrentKeyId, 'LATEST'),
                                            new Promise(r => setTimeout(() => r(null), 4000))
                                        ]);

                                        if (secretObj && secretObj.sharedKey) {
                                            const encrypted = await encryptMessage(content, secretObj.sharedKey);
                                            finalContent = encrypted.ciphertext;
                                            iv = encrypted.iv;
                                            encryptionVersion = 1;
                                            resolvedSenderKeyId = myCurrentKeyId || 'legacy';
                                            resolvedRecipientKeyId = secretObj.theirKeyId || 'legacy';

                                            // Multi-device E2EE for TEXT messages: also encrypt for up to 2 other recent peer device keys (last 7 days)
                                            if (messageType === 'TEXT' && content.length <= 16000) {
                                                try {
                                                    const peerData = await getRecipientKeysData(activeRecipientId);
                                                    const sevenDaysAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);
                                                    const altKeys = (peerData?.publicKeys || [])
                                                        .filter(k =>
                                                            k?.keyId &&
                                                            k?.publicKey &&
                                                            k.keyId !== resolvedRecipientKeyId &&
                                                            (k.keyId === 'legacy' || (k.createdAt && new Date(k.createdAt).getTime() >= sevenDaysAgo))
                                                        )
                                                        .slice(-2);

                                                    for (const alt of altKeys) {
                                                        try {
                                                            const altSecret = await Promise.race([
                                                                getSharedSecret(activeRecipientId, myCurrentKeyId, alt.keyId),
                                                                new Promise(r => setTimeout(() => r(null), 1500))
                                                            ]);
                                                            if (altSecret?.sharedKey) {
                                                                const altEnc = await encryptMessage(content, altSecret.sharedKey);
                                                                extraEnvelopes.push({
                                                                    recipientKeyId: alt.keyId,
                                                                    content: altEnc.ciphertext,
                                                                    iv: altEnc.iv
                                                                });
                                                            }
                                                        } catch (altErr) {}
                                                    }
                                                } catch (multiErr) {}
                                            }
                                        } else {
                                            console.warn("[E2EE] Secret key unresolvable with recipient, falling back safely:", activeRecipientId);
                                            finalContent = content;
                                            encryptionVersion = 0;
                                        }
                                    } catch (err) {
                                        console.warn("[E2EE] Encryption failed, sending plaintext fallback:", err);
                                        finalContent = content;
                                        encryptionVersion = 0;
                                    }
                                }
                            }

                            const payload = {
                                senderId: currentUser._id,
                                receiverId: get().activeRecipientId || undefined,
                                projectId,
                                content: finalContent,
                                iv,
                                encryptionVersion,
                                senderKeyId: resolvedSenderKeyId,
                                recipientKeyId: resolvedRecipientKeyId,
                                extraEnvelopes: extraEnvelopes.length > 0 ? extraEnvelopes : undefined,
                                messageType,
                                clientMessageId,
                                selfDestructDuration: Number(options.selfDestructDuration) || 0,
                                viewOnce: Boolean(options.viewOnce)
                            };
                            if (replyToId) payload.replyTo = replyToId;

                            // Queue in pending messages before releasing encrypting guard
                            set(state => {
                                const newPending = [...(state.pendingMessages || [])];
                                if (!newPending.some(p => p.payload.clientMessageId === clientMessageId)) {
                                    newPending.push({ payload, optimisticMsg });
                                }
                                return { pendingMessages: newPending };
                            });
                            encryptingClientMessageIds.delete(clientMessageId);

                            // Get or initialize active socket
                            let sock = useAuthStore.getState().socket;
                            if (!sock) {
                                useAuthStore.getState().connectSocket();
                                sock = useAuthStore.getState().socket;
                            }
                            if (!sock || !sock.connected) {
                                if (sock) sock.connect();
                                // Wait up to 5s for connection
                                await new Promise((r) => {
                                    sock = useAuthStore.getState().socket;
                                    if (sock && sock.connected) return r();
                                    const onConn = () => {
                                        if (sock) sock.off('connect', onConn);
                                        r();
                                    };
                                    if (sock) sock.once('connect', onConn);
                                    setTimeout(() => {
                                        if (sock) sock.off('connect', onConn);
                                        r();
                                    }, 5000);
                                });
                                sock = useAuthStore.getState().socket;
                            }

                            if (!sock || !sock.connected) {
                                console.warn('[Lifecycle] Socket still disconnected, keeping in pending queue and timing out after 15s');
                                setTimeout(() => {
                                    set(state => {
                                        const stillPending = state.pendingMessages.some(p => p.payload.clientMessageId === clientMessageId);
                                        if (stillPending) {
                                            const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== clientMessageId);
                                            const newMsgs = state.messages.map(m => m.clientMessageId === clientMessageId ? { ...m, status: 'FAILED' } : m);
                                            const newCache = { ...state.messagesCache };
                                            newCache[projectId] = newMsgs;
                                            return { pendingMessages: newPending, messages: newMsgs, messagesCache: newCache };
                                        }
                                        return state;
                                    });
                                }, 15000);
                                return resolve({ status: 'queued', messageId: clientMessageId });
                            }

                            // Active emission with 15s timeout
                            sock.timeout(15000).emit("send_project_message", payload, (err, response) => {
                                if (err) {
                                    console.warn("[Lifecycle] Emit timeout for message:", clientMessageId);
                                    set(state => {
                                        const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== clientMessageId);
                                        const newMsgs = state.messages.map(m => m.clientMessageId === clientMessageId ? { ...m, status: 'FAILED' } : m);
                                        const newCache = { ...state.messagesCache };
                                        newCache[projectId] = newMsgs;
                                        return { pendingMessages: newPending, messages: newMsgs, messagesCache: newCache };
                                    });
                                    resolve({ status: 'failed', error: 'Send timeout' });
                                } else if (response && response.status === 'ok') {
                                    set(state => {
                                        const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== clientMessageId);
                                        const newMsgs = state.messages.map(m => {
                                            if (m.clientMessageId === clientMessageId) {
                                                return { ...m, _id: response.messageId, status: 'SENT' };
                                            }
                                            return m;
                                        });
                                        const newCache = { ...state.messagesCache };
                                        newCache[projectId] = newMsgs;
                                        return { pendingMessages: newPending, messages: newMsgs, messagesCache: newCache };
                                    });
                                    resolve(response);
                                } else {
                                    console.warn("[Lifecycle] Send rejected:", response);
                                    set(state => {
                                        const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== clientMessageId);
                                        const newMsgs = state.messages.map(m => {
                                            if (m.clientMessageId === clientMessageId) {
                                                return { ...m, status: 'FAILED' };
                                            }
                                            return m;
                                        });
                                        const newCache = { ...state.messagesCache };
                                        newCache[projectId] = newMsgs;
                                        return { pendingMessages: newPending, messages: newMsgs, messagesCache: newCache };
                                    });
                                    resolve({ status: 'failed', error: response?.error || "Failed to send" });
                                }
                            });
                        } catch (outerErr) {
                            encryptingClientMessageIds.delete(clientMessageId);
                            console.error("[Lifecycle] sendProjectMessage fatal error:", outerErr);
                            set(state => {
                                const newPending = state.pendingMessages.filter(p => p.payload.clientMessageId !== clientMessageId);
                                const newMsgs = state.messages.map(m => m.clientMessageId === clientMessageId ? { ...m, status: 'FAILED' } : m);
                                const newCache = { ...state.messagesCache };
                                newCache[projectId] = newMsgs;
                                return { pendingMessages: newPending, messages: newMsgs, messagesCache: newCache };
                            });
                            resolve({ status: 'failed', error: outerErr.message });
                        }
                    })();
                });
            },

            flushOfflineQueue: async () => {
                const socket = useAuthStore.getState().socket;
                get().flushPendingMessages(socket);
            },

            editProjectMessage: async (messageId, projectId, newContent) => {
                return new Promise((resolve, reject) => {
                    const socket = useAuthStore.getState().socket;
                    if (!socket) return reject(new Error("No active socket connection"));
                    const currentUser = useAuthStore.getState().user;

                    // Optimistically update the message in local state and cache right away (WhatsApp-style instant update)
                    const now = new Date().toISOString();
                    set(state => {
                        const newMsgs = state.messages.map(m => {
                            if (m._id === messageId || m.clientMessageId === messageId) {
                                return {
                                    ...m,
                                    content: newContent,
                                    edited: true,
                                    editedAt: now
                                };
                            }
                            return m;
                        });
                        const newCache = { ...state.messagesCache };
                        if (projectId) newCache[projectId] = newMsgs;
                        return { messages: newMsgs, messagesCache: newCache };
                    });

                    (async () => {
                        let finalContent = newContent;
                        let newIv = null;
                        let encryptionVersion = 0;

                        let { activeRecipientId } = get();
                        if (!activeRecipientId && projectId) {
                            try {
                                const proj = useProjectStore.getState().projects.find(p => p._id === projectId);
                                if (proj) {
                                    const myId = currentUser._id.toString();
                                    const others = [proj.admin, ...(proj.collaborators || [])].filter(m => {
                                        if (!m) return false;
                                        const mId = (typeof m === 'object' ? m._id : m).toString();
                                        return mId !== myId;
                                    });
                                    if (others.length > 0) {
                                        activeRecipientId = (typeof others[0] === 'object' ? others[0]._id : others[0]).toString();
                                    }
                                }
                            } catch (e) {}
                        }

                        if (activeRecipientId) {
                            try {
                                const secretObj = await getSharedSecret(activeRecipientId, null, 'LATEST');
                                const sharedKey = secretObj ? (secretObj.sharedKey || secretObj) : null;
                                if (sharedKey) {
                                    const encrypted = await encryptMessage(newContent, sharedKey);
                                    finalContent = encrypted.ciphertext;
                                    newIv = encrypted.iv;
                                    encryptionVersion = 1;
                                }
                            } catch (err) {
                                console.warn('[E2EE] Edit encryption failed, falling back to plaintext edit:', err);
                            }
                        }

                        socket.timeout(10000).emit("edit_project_message", {
                            messageId,
                            senderId: currentUser._id,
                            newContent: finalContent,
                            newIv,
                            encryptionVersion,
                            projectId
                        }, (err, response) => {
                            if (err) {
                                console.warn("Socket edit timeout/ack:", err);
                                resolve({ status: 'ok' }); // optimistic already applied
                            } else if (response && response.status === 'error') {
                                reject(new Error(response.message));
                            } else {
                                resolve(response || { status: 'ok' });
                            }
                        });
                    })();
                });
            },

            /**
             * Called when a real-time socket message arrives.
             * Decrypts E2EE messages before inserting into state.
             * NOTE: This is async — callers should use .catch() if needed.
             */
            addMessage: async (msg) => {
                const { activeRecipientId } = get();

                // Check if this message is from myself (optimistic update already handled it)
                const myId = useAuthStore.getState().user?._id?.toString();
                const senderId = typeof msg.sender === 'object' ? msg.sender?._id?.toString() : msg.sender?.toString();
                const isOwnMessage = senderId === myId;

                // If peer sent a live message using a newer senderKeyId than our cached LATEST target, refresh LATEST immediately
                if (!isOwnMessage && senderId && msg.senderKeyId) {
                    const cachedKeys = recipientKeysMemoryCache.get(senderId)?.data;
                    const cachedLatestObj = Array.from(sharedSecretCache.entries()).find(([k]) => k.startsWith(`${senderId}_`) && k.endsWith('_LATEST'))?.[1];
                    if ((cachedLatestObj && cachedLatestObj.theirKeyId && cachedLatestObj.theirKeyId !== msg.senderKeyId) ||
                        (cachedKeys && cachedKeys.publicKey && !cachedKeys.publicKeys?.some(pk => pk.keyId === msg.senderKeyId && pk.publicKey === cachedKeys.publicKey))) {
                        invalidatePeerLatestSecret(senderId);
                        getRecipientKeysData(senderId, true).catch(() => {});
                    }
                }

                // Decrypt the incoming message and any nested replies using the unified pipeline
                let decryptedMsg = await decryptSingleMessage(msg, activeRecipientId);

                if (isOwnMessage) {
                    // Check if our own message was already perfectly preserved 
                    // We use clientMessageId to match our original frontend plaintext payload
                    if (msg.clientMessageId) {
                        const optimistic = get().messages.find(m => m.clientMessageId === msg.clientMessageId);
                        if (optimistic) {
                            decryptedMsg.content = optimistic.content; // keep perfectly preserved plaintext
                            if (optimistic.replyTo) {
                                decryptedMsg.replyTo = optimistic.replyTo; // preserve perfectly decrypted optimistic reply
                            }
                        }
                    }
                }

                // SAFETY NET: Cleaned up as the structure is heavily enforced now
                if (decryptedMsg.replyTo && decryptedMsg.replyTo.encryptionVersion === 1) {
                    decryptedMsg.replyTo.text = '⚠️ Nested decryption failed';
                }

                set((state) => {
                    const roomProjectId = decryptedMsg.projectId;
                    if (!roomProjectId) return state; // Ignore invalid messages

                    const currentMsgs = state.messagesCache[roomProjectId] || (state.currentProjectId === roomProjectId ? state.messages : []);

                    // RECONCILIATION
                    const newMessages = mergeMessages(currentMsgs, [decryptedMsg]);

                    return {
                        messages: state.currentProjectId === roomProjectId ? newMessages : state.messages,
                        messagesCache: { ...state.messagesCache, [roomProjectId]: newMessages }
                    };
                });
            },

            removeMessageFromUI: (messageId) => {
                set((state) => {
                    const newMessages = state.messages.filter(m => m._id !== messageId);
                    return {
                        messages: newMessages,
                        messagesCache: state.currentProjectId ? { ...state.messagesCache, [state.currentProjectId]: newMessages } : state.messagesCache
                    };
                });
            },

            updateMessage: async (updatedMsg) => {
                const { activeRecipientId } = get();
                const decryptedMsg = await decryptSingleMessage(updatedMsg, activeRecipientId);

                set((state) => {
                    const newMessages = state.messages.map(m => m._id === decryptedMsg._id ? decryptedMsg : m);
                    return {
                        messages: newMessages,
                        messagesCache: state.currentProjectId ? { ...state.messagesCache, [state.currentProjectId]: newMessages } : state.messagesCache
                    };
                });
            },

            deleteMessageLocally: (messageId) => {
                set((state) => {
                    const newMessages = state.messages.map(m =>
                        m._id === messageId ? { ...m, deleted: true, content: 'This message was deleted' } : m
                    );
                    return {
                        messages: newMessages,
                        messagesCache: state.currentProjectId ? { ...state.messagesCache, [state.currentProjectId]: newMessages } : state.messagesCache
                    };
                });
            },

            updateMessageStatus: (messageId, status) => {
                set(state => {
                    const newMessages = state.messages.map(m => m._id === messageId ? { ...m, status } : m);
                    return {
                        messages: newMessages,
                        messagesCache: state.currentProjectId ? { ...state.messagesCache, [state.currentProjectId]: newMessages } : state.messagesCache
                    };
                });
            },

            updateProjectMessagesStatus: (projectId, status, readerId) => {
                set(state => {
                    const newMessages = state.messages.map(m => {
                        const senderId = typeof m.sender === 'object' ? m.sender?._id : m.sender;
                        if (senderId !== readerId && m.status !== 'READ') {
                            return { ...m, status: 'READ' };
                        }
                        return m;
                    });
                    return {
                        messages: newMessages,
                        messagesCache: { ...state.messagesCache, [projectId]: newMessages }
                    };
                });
            },

            clearProjectChat: async (projectId) => {
                try {
                    const res = await apiFetch(`/api/chats/project/${projectId}/clear`, {
                        method: 'DELETE'
                    });
                    if (!res.ok) {
                        const data = await res.json();
                        throw new Error(data.message);
                    }
                    const socket = useAuthStore.getState().socket;
                    if (socket) socket.emit("clear_project_chat", projectId);
                    set(state => ({
                        messages: [],
                        messagesCache: { ...state.messagesCache, [projectId]: [] }
                    }));
                } catch (error) {
                    console.error("Error clearing chat:", error);
                }
            },

            clearMessagesLocally: () => {
                set(state => ({
                    messages: [],
                    messagesCache: state.currentProjectId ? { ...state.messagesCache, [state.currentProjectId]: [] } : state.messagesCache
                }));
            },

            updateChatsList: () => { /* bring chat to top */ }
        }),
        {
            name: 'chatapp-offline-cache',
            partialize: (state) => {
                // High-performance cache pruning: Only save the last 30 text messages per project
                // and strip massive Base64 images to prevent synchronous localStorage freezes!
                const sanitizedCache = {};
                if (state.messagesCache) {
                    for (const [pId, msgs] of Object.entries(state.messagesCache)) {
                        if (Array.isArray(msgs)) {
                            sanitizedCache[pId] = msgs.slice(-30).map(m => {
                                if (m.messageType === 'IMAGE' && typeof m.content === 'string' && m.content.startsWith('data:')) {
                                    return { ...m, content: '[Image attachment]' };
                                }
                                return m;
                            });
                        }
                    }
                }
                return {
                    messagesCache: sanitizedCache,
                    chats: state.chats || [],
                    pendingMessages: (state.pendingMessages || []).slice(-10)
                };
            },
        }
    )
);
