import express from 'express';
import User from '../models/User.js';
import { authenticateUser, requireApprovedUser } from '../middleware/auth.js';

const router = express.Router();

// @route   POST /api/notifications/subscribe
// @desc    Subscribe a device to push notifications
// @access  Private (Approved users only)
router.post('/subscribe', authenticateUser, requireApprovedUser, async (req, res) => {
    try {
        const subscription = req.body;
        if (
            !subscription ||
            typeof subscription !== 'object' ||
            typeof subscription.endpoint !== 'string' ||
            !subscription.endpoint.startsWith('https://') ||
            subscription.endpoint.length > 1024 ||
            !subscription.keys ||
            typeof subscription.keys.p256dh !== 'string' ||
            typeof subscription.keys.auth !== 'string'
        ) {
            return res.status(400).json({ message: 'Invalid push subscription object' });
        }

        const sanitizedSubscription = {
            endpoint: subscription.endpoint,
            expirationTime: subscription.expirationTime || null,
            keys: {
                p256dh: subscription.keys.p256dh,
                auth: subscription.keys.auth
            }
        };

        const userId = req.user._id;

        // Disassociate this endpoint from any other user accounts to prevent cross-account push leaks
        await User.updateMany(
            { _id: { $ne: userId }, 'pushSubscriptions.endpoint': sanitizedSubscription.endpoint },
            { $pull: { pushSubscriptions: { endpoint: sanitizedSubscription.endpoint } } }
        );

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        if (!Array.isArray(user.pushSubscriptions)) {
            user.pushSubscriptions = [];
        }

        // Remove old occurrences of this endpoint from this user's list
        user.pushSubscriptions = user.pushSubscriptions.filter(
            sub => sub && sub.endpoint !== sanitizedSubscription.endpoint
        );

        // Add fresh sanitized subscription
        user.pushSubscriptions.push(sanitizedSubscription);

        // Keep at most 3 active endpoints per user
        if (user.pushSubscriptions.length > 3) {
            user.pushSubscriptions = user.pushSubscriptions.slice(-3);
        }

        await user.save();

        res.status(201).json({ success: true, message: 'Subscription saved successfully', count: user.pushSubscriptions.length });
    } catch (err) {
        console.error("Push Subscribe Error: ", err);
        res.status(500).json({ message: 'Failed to save push subscription' });
    }
});

export default router;
