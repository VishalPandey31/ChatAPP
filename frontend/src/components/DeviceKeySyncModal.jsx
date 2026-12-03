import React, { useState } from 'react';
import { X, KeyRound, Upload, Download, Trash2, ShieldCheck, AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { apiFetch } from '../utils/api';
import { useAuthStore } from '../store/authStore';
import { encryptKeyRingWithPassphrase, decryptKeyRingWithPassphrase } from '../utils/cryptoUtils';

export default function DeviceKeySyncModal({ isOpen, onClose }) {
    const { exportDeviceKeyRingPayload, mergeDeviceKeysIntoLocal, myCurrentKeyId, myKeyRing } = useAuthStore();
    const [mode, setMode] = useState('import'); // 'export' | 'import'
    const [passphrase, setPassphrase] = useState('');
    const [showPassphrase, setShowPassphrase] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState(null); // { type: 'ok' | 'err', text: string }

    if (!isOpen) return null;

    const localKeyCount = Object.keys(myKeyRing?.keys || {}).length;

    const handlePushKeys = async (e) => {
        e.preventDefault();
        if (busy) return;
        setStatus(null);
        if (passphrase.trim().length < 6) {
            setStatus({ type: 'err', text: 'Kam se kam 6 characters ka secret Sync Passphrase daalo.' });
            return;
        }
        setBusy(true);
        try {
            const ring = await exportDeviceKeyRingPayload();
            const keyCount = Object.keys(ring?.keys || {}).length;
            if (keyCount === 0) {
                throw new Error('Is device par koi E2EE key nahi mili.');
            }
            const { encryptedKeyRing, encryptedKeyRingIv } = await encryptKeyRingWithPassphrase(ring, passphrase.trim());
            const res = await apiFetch('/api/auth/keys/backup', {
                method: 'POST',
                body: JSON.stringify({ encryptedKeyRing, encryptedKeyRingIv })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Sync upload failed');
            setStatus({
                type: 'ok',
                text: `${keyCount} device key(s) zero-knowledge encrypted form me sync ho gayi! Ab dusre device par "Import & Merge" me same passphrase daalo.`
            });
        } catch (err) {
            setStatus({ type: 'err', text: err.message || 'Failed to push keys.' });
        } finally {
            setBusy(false);
        }
    };

    const handleImportKeys = async (e) => {
        e.preventDefault();
        if (busy) return;
        setStatus(null);
        if (!passphrase.trim()) {
            setStatus({ type: 'err', text: 'Wohi Sync Passphrase daalo jo dusre device par set kiya tha.' });
            return;
        }
        setBusy(true);
        try {
            const res = await apiFetch('/api/auth/keys/backup');
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Synced keys not found.');

            const decryptedRing = await decryptKeyRingWithPassphrase(
                data.encryptedKeyRing,
                data.encryptedKeyRingIv,
                passphrase.trim()
            );
            const result = await mergeDeviceKeysIntoLocal(decryptedRing);
            setStatus({
                type: 'ok',
                text: `Sync done! ${result.addedCount} nayi key(s) merge hui (Total keys: ${result.totalKeys}). Chats auto-decrypt ho rahe hain.`
            });
            setPassphrase('');
        } catch (err) {
            setStatus({ type: 'err', text: err.message || 'Failed to import keys.' });
        } finally {
            setBusy(false);
        }
    };

    const handleWipeCloudSync = async () => {
        if (busy) return;
        setBusy(true);
        setStatus(null);
        try {
            const res = await apiFetch('/api/auth/keys/backup', { method: 'DELETE' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'Wipe failed');
            setStatus({ type: 'ok', text: 'Server se synced key bundle permanently delete ho gaya.' });
        } catch (err) {
            setStatus({ type: 'err', text: err.message || 'Failed to wipe sync blob.' });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            style={{ position: 'fixed', inset: 0, zIndex: 999999, backgroundColor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}
            onClick={onClose}
        >
            <div
                style={{ backgroundColor: '#0F172A', border: '1px solid #334155', borderRadius: '16px', padding: '22px', width: '400px', maxWidth: '94vw', boxShadow: '0 20px 30px rgba(0,0,0,0.7)', color: '#F8FAFC', fontFamily: '"Inter", sans-serif' }}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '700', fontSize: '16px', color: '#60A5FA' }}>
                        <KeyRound size={20} />
                        <span>Device Key Sync (PC ↔ Phone)</span>
                    </div>
                    <X size={18} style={{ color: '#94A3B8', cursor: 'pointer' }} onClick={onClose} />
                </div>

                <div style={{ backgroundColor: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: '10px', padding: '10px 12px', fontSize: '12px', color: '#A7F3D0', display: 'flex', gap: '8px', alignItems: 'flex-start', marginBottom: '14px', lineHeight: '1.45' }}>
                    <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: '1px', color: '#34D399' }} />
                    <div>
                        Zero-Knowledge Encrypted: Keys browser me PBKDF2 + AES-GCM-256 se lock hoti hain. Server ya hacker bina tumhare passphrase ke kuch nahi dekh sakta.
                        <div style={{ color: '#94A3B8', marginTop: '4px' }}>
                            Active device key: <code style={{ color: '#E2E8F0' }}>{(myCurrentKeyId || 'legacy').slice(0, 12)}...</code> ({localKeyCount} local key(s))
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
                    <button
                        type="button"
                        onClick={() => { setMode('import'); setStatus(null); }}
                        style={{
                            flex: 1,
                            padding: '9px 10px',
                            borderRadius: '8px',
                            border: mode === 'import' ? '1px solid #3B82F6' : '1px solid #1E293B',
                            backgroundColor: mode === 'import' ? 'rgba(59, 130, 246, 0.2)' : '#020617',
                            color: mode === 'import' ? '#93C5FD' : '#94A3B8',
                            fontWeight: '600',
                            fontSize: '13px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px'
                        }}
                    >
                        <Download size={15} /> Import & Merge
                    </button>
                    <button
                        type="button"
                        onClick={() => { setMode('export'); setStatus(null); }}
                        style={{
                            flex: 1,
                            padding: '9px 10px',
                            borderRadius: '8px',
                            border: mode === 'export' ? '1px solid #8B5CF6' : '1px solid #1E293B',
                            backgroundColor: mode === 'export' ? 'rgba(139, 92, 246, 0.2)' : '#020617',
                            color: mode === 'export' ? '#DDD6FE' : '#94A3B8',
                            fontWeight: '600',
                            fontSize: '13px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px'
                        }}
                    >
                        <Upload size={15} /> Push This Device
                    </button>
                </div>

                <form onSubmit={mode === 'export' ? handlePushKeys : handleImportKeys}>
                    <label style={{ display: 'block', fontSize: '12px', color: '#94A3B8', marginBottom: '6px' }}>
                        {mode === 'export'
                            ? 'Step 1 (PC par): Secret Sync Passphrase set karo (min 6 chars)'
                            : 'Step 2 (Phone par): Same Sync Passphrase daal kar PC keys merge karo'}
                    </label>
                    <div style={{ position: 'relative', marginBottom: '12px' }}>
                        <input
                            type={showPassphrase ? 'text' : 'password'}
                            value={passphrase}
                            onChange={(e) => setPassphrase(e.target.value)}
                            placeholder="Enter secret sync passphrase..."
                            autoComplete="off"
                            style={{
                                width: '100%',
                                padding: '11px 40px 11px 12px',
                                borderRadius: '8px',
                                backgroundColor: '#020617',
                                border: '1px solid #334155',
                                color: '#F8FAFC',
                                fontSize: '14px',
                                outline: 'none',
                                boxSizing: 'border-box'
                            }}
                        />
                        <button
                            type="button"
                            onClick={() => setShowPassphrase(v => !v)}
                            aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                            style={{
                                position: 'absolute',
                                right: '10px',
                                top: '50%',
                                transform: 'translateY(-50%)',
                                background: 'transparent',
                                border: 'none',
                                color: '#94A3B8',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                padding: '4px'
                            }}
                        >
                            {showPassphrase ? <EyeOff size={17} /> : <Eye size={17} />}
                        </button>
                    </div>
                    <button
                        type="submit"
                        disabled={busy}
                        style={{
                            width: '100%',
                            padding: '10px 14px',
                            borderRadius: '8px',
                            border: 'none',
                            backgroundColor: mode === 'export' ? '#7C3AED' : '#2563EB',
                            color: '#FFFFFF',
                            fontWeight: '600',
                            fontSize: '14px',
                            cursor: busy ? 'not-allowed' : 'pointer',
                            opacity: busy ? 0.7 : 1
                        }}
                    >
                        {busy
                            ? 'Processing...'
                            : mode === 'export'
                            ? 'Encrypt & Push Keys from This Device'
                            : 'Fetch, Decrypt & Merge Keys'}
                    </button>
                </form>

                {status && (
                    <div style={{
                        marginTop: '12px',
                        padding: '10px 12px',
                        borderRadius: '8px',
                        fontSize: '12.5px',
                        lineHeight: '1.4',
                        display: 'flex',
                        gap: '8px',
                        alignItems: 'flex-start',
                        backgroundColor: status.type === 'ok' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                        border: status.type === 'ok' ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(239, 68, 68, 0.35)',
                        color: status.type === 'ok' ? '#6EE7B7' : '#FCA5A5'
                    }}>
                        {status.type === 'ok' ? <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: '1px' }} /> : <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />}
                        <span>{status.text}</span>
                    </div>
                )}

                <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid #1E293B', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '11.5px', color: '#64748B' }}>Sync complete hone ke baad blob wipe kar sakte ho:</span>
                    <button
                        type="button"
                        onClick={handleWipeCloudSync}
                        disabled={busy}
                        style={{
                            backgroundColor: 'transparent',
                            border: '1px solid rgba(239, 68, 68, 0.4)',
                            color: '#F87171',
                            borderRadius: '6px',
                            padding: '5px 9px',
                            fontSize: '11.5px',
                            fontWeight: '600',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                        }}
                    >
                        <Trash2 size={12} /> Wipe Sync
                    </button>
                </div>
            </div>
        </div>
    );
}
