import React, { useEffect } from 'react';
import EmojiPicker from 'emoji-picker-react';
import SafeErrorBoundary from './SafeErrorBoundary';

const FALLBACK_EMOJI_GROUPS = [
  {
    label: 'Smileys & Love',
    emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '😉', '😌', '😍', '🥰', '😘', '😗', '😙', '😚', '😋', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🤩', '🥳', '🥺', '🥹', '😢', '😭', '😤', '😠', '🤯', '😳', '🥵', '🥶', '😱', '🤗', '🤔', '🤭', '🤫', '🤥', '😶', '😐', '🙄', '😬', '😴', '🤤', '😷']
  },
  {
    label: 'Hearts & Gestures',
    emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❤️‍🔥', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👏', '🙌', '🫶', '🙏', '🤝', '💪', '🫂']
  },
  {
    label: 'Fun & Celebration',
    emojis: ['🔥', '✨', '⭐', '🌟', '💫', '🎉', '🎊', '🎈', '🎁', '🎂', '🌹', '🌸', '💐', '☀️', '🌙', '🌈', '☕', '🍕', '🍔', '🍫', '🎵', '🎶', '💯', '✅', '❌', '⚡', '👀', '💀', '🙈', '🙉', '🙊']
  }
];

const NativeFallbackEmojiGrid = ({ onSelect, onClose }) => (
  <div style={{
    backgroundColor: '#111827',
    borderRadius: '20px 20px 0 0',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    borderTop: '1px solid #243044'
  }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid #1E293B' }}>
      <span style={{ color: '#E2E8F0', fontSize: '14px', fontWeight: '600' }}>Emojis</span>
      <button
        type="button"
        onClick={onClose}
        style={{ background: '#1E293B', color: '#94A3B8', border: 'none', borderRadius: '8px', padding: '4px 10px', cursor: 'pointer', fontSize: '12px', fontWeight: '600' }}
      >
        Done
      </button>
    </div>
    <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px' }}>
      {FALLBACK_EMOJI_GROUPS.map(group => (
        <div key={group.label} style={{ marginBottom: '14px' }}>
          <div style={{ color: '#94A3B8', fontSize: '12px', fontWeight: '600', marginBottom: '8px' }}>{group.label}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(38px, 1fr))', gap: '6px' }}>
            {group.emojis.map(em => (
              <button
                key={em}
                type="button"
                onClick={() => onSelect({ emoji: em })}
                style={{
                  background: 'transparent',
                  border: 'none',
                  fontSize: '24px',
                  padding: '6px',
                  borderRadius: '10px',
                  cursor: 'pointer',
                  lineHeight: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                {em}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  </div>
);

const SafeEmojiPicker = ({ onEmojiSelect, onClose }) => {
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleSafeSelect = (emojiData) => {
    try {
      if (emojiData && emojiData.emoji) {
        onEmojiSelect?.(emojiData);
      }
    } catch (err) {
      console.error('[SafeEmojiPicker] Selection handler error:', err);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100000,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        backgroundColor: 'rgba(0,0,0,0.5)',
        animation: 'fadeIn 0.2s forwards'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose?.();
        }
      }}
    >
      <style>{`
        .picker-gboard-style .EmojiPickerReact { border: none !important; border-radius: 20px 20px 0 0 !important; background-color: #111827 !important; }
        .picker-gboard-style .epr-emoji-category-label { background-color: #111827 !important; color: #94A3B8 !important; }
        .picker-gboard-style .epr-search { background-color: #1E293B !important; border-color: #334155 !important; color: #F8FAFC !important; }
      `}</style>
      <div
        className="picker-gboard-style"
        style={{ height: '45vh', minHeight: '280px', maxHeight: '420px', width: '100%', animation: 'slideUp 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards' }}
        onClick={(e) => e.stopPropagation()}
      >
        <SafeErrorBoundary
          fallback={() => (
            <NativeFallbackEmojiGrid onSelect={handleSafeSelect} onClose={onClose} />
          )}
        >
          <EmojiPicker
            theme="dark"
            emojiStyle="native"
            lazyLoadEmojis={true}
            width="100%"
            height="100%"
            skinTonesDisabled
            searchDisabled={false}
            previewConfig={{ showPreview: false }}
            onEmojiClick={handleSafeSelect}
          />
        </SafeErrorBoundary>
      </div>
    </div>
  );
};

export default SafeEmojiPicker;
