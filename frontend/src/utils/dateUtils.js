/**
 * Extracts a reliable Date object from a chat message.
 * Falls back to MongoDB ObjectId timestamp if createdAt/timestamp is missing.
 */
export function getMessageDate(msg) {
    if (!msg) return new Date();

    const rawDate = msg.createdAt || msg.timestamp || msg.updatedAt;
    if (rawDate) {
        const parsed = new Date(rawDate);
        if (!isNaN(parsed.getTime())) {
            return parsed;
        }
    }

    // Fallback: extract 4-byte Unix timestamp from MongoDB 24-char hex ObjectId
    const rawId = msg._id || msg.id;
    if (rawId) {
        const idStr = String(rawId);
        if (/^[0-9a-fA-F]{24}$/.test(idStr)) {
            const seconds = parseInt(idStr.substring(0, 8), 16);
            if (!isNaN(seconds) && seconds > 0) {
                return new Date(seconds * 1000);
            }
        }
    }

    // Extra fallback: extract 13-digit epoch ms from clientMessageId if present
    if (msg.clientMessageId && typeof msg.clientMessageId === 'string') {
        const match = msg.clientMessageId.match(/(\d{13})/);
        if (match) {
            const ms = Number(match[1]);
            const d = new Date(ms);
            if (!isNaN(d.getTime())) return d;
        }
    }

    return new Date();
}

/**
 * Returns local calendar day key YYYY-MM-DD for grouping messages by day.
 */
export function getCalendarDayKey(msgOrDate) {
    const d = msgOrDate instanceof Date ? msgOrDate : getMessageDate(msgOrDate);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * Formats calendar day label WhatsApp-style:
 * Today -> "Today"
 * Yesterday -> "Yesterday"
 * Older -> "30 November 2026"
 */
export function formatChatDateLabel(msgOrDate) {
    const d = msgOrDate instanceof Date ? msgOrDate : getMessageDate(msgOrDate);
    if (isNaN(d.getTime())) return 'Today';

    const now = new Date();
    const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffDays = Math.round((today.getTime() - msgDay.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';

    return d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });
}

/**
 * Formats message time HH:MM safely with ObjectId fallback.
 */
export function formatMessageTime(msg) {
    const d = getMessageDate(msg);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
