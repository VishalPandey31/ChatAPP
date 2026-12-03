import User from '../models/User.js';
import Project from '../models/Project.js';
import Chat from '../models/Chat.js';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const generateToken = (userId, res) => {
    if (!process.env.JWT_SECRET) {
        throw new Error('JWT_SECRET is not configured');
    }

    const token = jwt.sign({ userId }, process.env.JWT_SECRET, {
        expiresIn: '24h'
    });

    res.cookie('token', token, {
        httpOnly: true,
        sameSite: 'none',
        secure: true
        // No maxAge => session cookie that expires when browser/tab session ends
    });

    return token;
};

// @desc    Admin Registration
export const registerAdmin = async (req, res) => {
    try {
        const { secretCode, email, password, confirmPassword, securityQuestionAnswer } = req.body;

        if (typeof secretCode !== 'string' || typeof email !== 'string' || typeof password !== 'string' || typeof confirmPassword !== 'string') {
            return res.status(400).json({ message: 'Registration failed. Invalid credentials or configuration.' });
        }

        if (secretCode !== process.env.ADMIN_SECRET_CODE) {
            return res.status(400).json({ message: 'Registration failed. Invalid credentials or configuration.' });
        }

        if (password !== confirmPassword || password.length < 6) {
            return res.status(400).json({ message: 'Registration failed. Invalid credentials or configuration.' });
        }

        // Case-insensitive, whitespace-trimmed check
        const formattedAnswer = typeof securityQuestionAnswer === 'string' ? securityQuestionAnswer.trim().toLowerCase() : '';
        if (formattedAnswer !== 'freefire') {
            return res.status(400).json({ message: 'Registration failed. Invalid credentials or configuration.' });
        }

        const cleanEmail = email.trim();
        const userExists = await User.findOne({ email: cleanEmail });
        if (userExists) {
            return res.status(400).json({ message: 'Registration failed. Invalid credentials or configuration.' });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const user = await User.create({
            email: cleanEmail,
            password: hashedPassword,
            role: 'ADMIN',
            approvalStatus: 'APPROVED', // Admins are auto-approved
            accountStatus: 'ACTIVE'
        });

        if (user) {
            const token = generateToken(user._id, res);
            res.status(201).json({
                _id: user._id,
                email: user.email,
                role: user.role,
                token
            });
        } else {
            res.status(400).json({ message: 'Invalid user data' });
        }
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error during registration' });
    }
};

// @desc    Admin Login
export const loginAdmin = async (req, res) => {
    try {
        const { email, password } = req.body;
        if (typeof email !== 'string' || typeof password !== 'string') {
            return res.status(400).json({ message: 'Invalid email or password format' });
        }

        const user = await User.findOne({ email: email.trim(), role: 'ADMIN' }).select('+password');
        if (!user || user.accountStatus !== 'ACTIVE') {
            return res.status(401).json({ message: 'Invalid credentials or account revoked.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid email or password' });
        }

        const token = generateToken(user._id, res);

        res.json({
            _id: user._id,
            email: user.email,
            role: user.role,
            approvalStatus: user.approvalStatus,
            token
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error during login' });
    }
};

// @desc    Normal User Login
export const loginUser = async (req, res) => {
    try {
        const { email, password } = req.body;
        if (typeof email !== 'string' || typeof password !== 'string') {
            return res.status(400).json({ message: 'Invalid email or password format' });
        }

        const user = await User.findOne({ email: email.trim(), role: 'USER' }).select('+password');
        if (!user) {
            return res.status(401).json({ message: 'Invalid email or password' });
        }

        if (user.accountStatus !== 'ACTIVE') {
            return res.status(403).json({ message: 'Your account has been removed by the administrator. Please contact the administrator.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid email or password' });
        }

        const token = generateToken(user._id, res);

        res.json({
            _id: user._id,
            email: user.email,
            name: user.name,
            role: user.role,
            approvalStatus: user.approvalStatus,
            accountStatus: user.accountStatus,
            token
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error during login' });
    }
};

export const logout = (req, res) => {
    res.cookie('token', '', {
        httpOnly: true,
        sameSite: 'none',
        secure: true,
        expires: new Date(0)
    });
    res.status(200).json({ message: 'Logged out successfully' });
};

// @desc Get current user details
export const getMe = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).select('-password -encryptedKeyRing -encryptedKeyRingIv');
        res.status(200).json(user);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server Error' });
    }
};

// @desc Upload / Update E2EE Public Key for this user
export const uploadPublicKey = async (req, res) => {
    try {
        const { keyId, publicKey } = req.body;

        if (!publicKey || typeof publicKey !== 'string' || publicKey.length > 2048) {
            return res.status(400).json({ message: 'Invalid public key format.' });
        }

        const effectiveKeyId = (typeof keyId === 'string' && keyId.trim()) ? keyId.trim().slice(0, 128) : 'legacy';

        for (let attempt = 0; attempt < 3; attempt++) {
            const user = await User.findById(req.user._id);
            if (!user) return res.status(404).json({ message: 'User not found.' });

            // Update active publicKey slot
            user.publicKey = publicKey;

            // Deduplicate publicKeys array to eliminate redundant duplicates
            let existingKeys = (user.publicKeys || []).filter(k => k && k.keyId !== effectiveKeyId);
            existingKeys.push({ keyId: effectiveKeyId, publicKey, createdAt: new Date() });

            // Keep legacy key + at most 30 recent unique keys
            if (existingKeys.length > 30) {
                const legacyEntry = existingKeys.find(k => k.keyId === 'legacy');
                existingKeys = existingKeys.slice(-30);
                if (legacyEntry && !existingKeys.some(k => k.keyId === 'legacy')) {
                    existingKeys.unshift(legacyEntry);
                }
            }

            user.publicKeys = existingKeys;
            try {
                await user.save();

                // Notify online peers in shared projects so they immediately switch LATEST encryption target
                try {
                    const io = req.app.get('io');
                    if (io) {
                        const sharedProjects = await Project.find({
                            $or: [{ admin: req.user._id }, { collaborators: req.user._id }]
                        }).select('_id').lean();
                        const payload = {
                            userId: String(req.user._id),
                            keyId: effectiveKeyId,
                            publicKey
                        };
                        sharedProjects.forEach(p => {
                            io.to(String(p._id)).emit('e2ee:peer_key_updated', payload);
                        });
                    }
                } catch (emitErr) {}

                return res.status(200).json({ message: 'Public key registered successfully.', keyId: effectiveKeyId });
            } catch (saveErr) {
                if (saveErr.name === 'VersionError' && attempt < 2) {
                    continue;
                }
                throw saveErr;
            }
        }
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server Error' });
    }
};

// @desc Fetch another user's E2EE Public Key by userId (shared chat/project members only)
export const getPublicKey = async (req, res) => {
    try {
        const { userId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: 'Invalid user ID.' });
        }

        const requesterId = req.user._id.toString();
        if (requesterId !== userId && req.user.role !== 'ADMIN') {
            const [sharedProject, sharedChat] = await Promise.all([
                Project.exists({
                    $and: [
                        { $or: [{ admin: req.user._id }, { collaborators: req.user._id }] },
                        { $or: [{ admin: userId }, { collaborators: userId }] }
                    ]
                }),
                Chat.exists({ participants: { $all: [req.user._id, userId] } })
            ]);
            if (!sharedProject && !sharedChat) {
                return res.status(403).json({ message: 'Unauthorized key lookup.' });
            }
        }

        const user = await User.findById(userId).select('publicKey publicKeys name').lean();
        if (!user) return res.status(404).json({ message: 'User not found.' });

        // Deduplicate publicKeys array by keyId so client receives clean unique keys
        const uniqueKeysMap = new Map();
        for (const k of (user.publicKeys || [])) {
            if (k && k.keyId && k.publicKey) {
                uniqueKeysMap.set(k.keyId, { keyId: k.keyId, publicKey: k.publicKey, createdAt: k.createdAt });
            }
        }

        res.status(200).json({
            publicKey: user.publicKey, // active/latest public key
            publicKeys: Array.from(uniqueKeysMap.values())
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server Error' });
    }
};

// @desc Zero-Knowledge Encrypted Key Ring Sync Upload (Encrypted strictly client-side with PBKDF2 + AES-GCM)
export const uploadEncryptedKeyRing = async (req, res) => {
    try {
        const { encryptedKeyRing, encryptedKeyRingIv, clear } = req.body || {};
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'User not found.' });

        if (clear === true) {
            user.encryptedKeyRing = null;
            user.encryptedKeyRingIv = null;
            await user.save();
            return res.status(200).json({ message: 'Encrypted key sync data cleared from server.' });
        }

        if (typeof encryptedKeyRing !== 'string' || !encryptedKeyRing || encryptedKeyRing.length > 131072 ||
            typeof encryptedKeyRingIv !== 'string' || !encryptedKeyRingIv || encryptedKeyRingIv.length > 256) {
            return res.status(400).json({ message: 'Invalid encrypted key sync payload.' });
        }

        user.encryptedKeyRing = encryptedKeyRing;
        user.encryptedKeyRingIv = encryptedKeyRingIv;
        await user.save();

        return res.status(200).json({ message: 'Zero-knowledge encrypted key sync uploaded.' });
    } catch (error) {
        console.error('uploadEncryptedKeyRing error:', error);
        return res.status(500).json({ message: 'Server error saving key sync.' });
    }
};

// @desc Fetch Zero-Knowledge Encrypted Key Ring Sync Blob
export const getEncryptedKeyRing = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).select('encryptedKeyRing encryptedKeyRingIv').lean();
        if (!user || !user.encryptedKeyRing || !user.encryptedKeyRingIv) {
            return res.status(404).json({ message: 'No synced key bundle found. Push keys from your other device first.' });
        }
        return res.status(200).json({
            encryptedKeyRing: user.encryptedKeyRing,
            encryptedKeyRingIv: user.encryptedKeyRingIv
        });
    } catch (error) {
        console.error('getEncryptedKeyRing error:', error);
        return res.status(500).json({ message: 'Server error fetching key sync.' });
    }
};

// @desc Delete Zero-Knowledge Encrypted Key Ring Sync Blob from Server
export const clearEncryptedKeyRing = async (req, res) => {
    try {
        await User.findByIdAndUpdate(req.user._id, {
            $set: { encryptedKeyRing: null, encryptedKeyRingIv: null }
        });
        return res.status(200).json({ message: 'Server key sync bundle wiped.' });
    } catch (error) {
        console.error('clearEncryptedKeyRing error:', error);
        return res.status(500).json({ message: 'Server error clearing key sync.' });
    }
};

// @desc Save user's 128-d Face Biometric Descriptor & eye baseline
export const saveFaceProfile = async (req, res) => {
    try {
        const { descriptor, eyeRatioBaseline } = req.body;
        if (!descriptor || !Array.isArray(descriptor) || descriptor.length !== 128) {
            return res.status(400).json({ message: 'Invalid face biometric descriptor. Exactly 128 float values required.' });
        }
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'User not found.' });

        user.faceProfile = {
            isConfigured: true,
            descriptor: descriptor.map(Number),
            enrolledAt: new Date(),
            eyeRatioBaseline: Number(eyeRatioBaseline) || 0.2
        };
        user.antiSnatchProtection = true;
        await user.save();

        res.status(200).json({
            success: true,
            message: 'Face biometric template registered successfully.',
            isConfigured: true,
            enrolledAt: user.faceProfile.enrolledAt
        });
    } catch (error) {
        console.error('Save face profile error:', error);
        res.status(500).json({ message: 'Server error saving face biometric profile.' });
    }
};

// @desc Get user's Face Biometric profile and descriptor for client verification
export const getFaceProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).select('faceProfile antiSnatchProtection');
        if (!user) return res.status(404).json({ message: 'User not found.' });
        res.status(200).json({
            isConfigured: user.faceProfile?.isConfigured || false,
            descriptor: user.faceProfile?.descriptor || [],
            enrolledAt: user.faceProfile?.enrolledAt || null,
            eyeRatioBaseline: user.faceProfile?.eyeRatioBaseline || 0.2,
            antiSnatchProtection: user.antiSnatchProtection !== false
        });
    } catch (error) {
        console.error('Get face profile error:', error);
        res.status(500).json({ message: 'Server error retrieving face biometric profile.' });
    }
};

// @desc Clear user's Face Biometric profile (allow re-enrollment)
export const deleteFaceProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'User not found.' });
        user.faceProfile = { isConfigured: false, descriptor: [], enrolledAt: null, eyeRatioBaseline: null };
        await user.save();
        res.status(200).json({ success: true, message: 'Face biometric profile cleared successfully.' });
    } catch (error) {
        console.error('Delete face profile error:', error);
        res.status(500).json({ message: 'Server error deleting face biometric profile.' });
    }
};

// @desc Toggle real-time anti-snatch eye/face protection
export const toggleAntiSnatch = async (req, res) => {
    try {
        const { enabled } = req.body;
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'User not found.' });
        user.antiSnatchProtection = Boolean(enabled);
        await user.save();
        res.status(200).json({ success: true, antiSnatchProtection: user.antiSnatchProtection });
    } catch (error) {
        console.error('Toggle anti-snatch error:', error);
        res.status(500).json({ message: 'Server error toggling anti-snatch protection.' });
    }
};

// @desc Verify password for security unlock when phone is snatched or face mismatch occurs
export const unlockWithPassword = async (req, res) => {
    try {
        const { password } = req.body;
        if (typeof password !== 'string' || !password) {
            return res.status(400).json({ message: 'Password is required to unlock.' });
        }
        const user = await User.findById(req.user._id).select('+password');
        if (!user) return res.status(404).json({ message: 'User not found.' });
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid password. Unlock failed.' });
        }
        res.status(200).json({ success: true, message: 'Unlocked successfully.' });
    } catch (error) {
        console.error('Unlock error:', error);
        res.status(500).json({ message: 'Server error verifying password.' });
    }
};
