import express from 'express';
import {
    registerAdmin,
    loginAdmin,
    loginUser,
    logout,
    getMe,
    uploadPublicKey,
    getPublicKey,
    uploadEncryptedKeyRing,
    getEncryptedKeyRing,
    clearEncryptedKeyRing,
    saveFaceProfile,
    getFaceProfile,
    deleteFaceProfile,
    toggleAntiSnatch,
    unlockWithPassword
} from '../controllers/authController.js';
import { authenticateUser, requireApprovedUser } from '../middleware/auth.js';

const router = express.Router();

router.post('/admin/register', registerAdmin);
router.post('/admin/login', loginAdmin);
router.post('/user/login', loginUser);
router.post('/logout', logout);
router.get('/me', authenticateUser, getMe);

// E2EE Encrypted Key Ring Backup / Device Sync Routes (MUST come before /keys/:userId)
router.post('/keys/backup', authenticateUser, requireApprovedUser, uploadEncryptedKeyRing);
router.get('/keys/backup', authenticateUser, requireApprovedUser, getEncryptedKeyRing);
router.delete('/keys/backup', authenticateUser, requireApprovedUser, clearEncryptedKeyRing);

// E2EE Public Key Routes (Strictly approved active members only)
router.post('/keys/upload', authenticateUser, requireApprovedUser, uploadPublicKey);       // Upload my public key
router.get('/keys/:userId', authenticateUser, requireApprovedUser, getPublicKey);           // Fetch someone's public key

// Face Biometric & Couple Anti-Snatch Routes
router.post('/face/register', authenticateUser, requireApprovedUser, saveFaceProfile);
router.get('/face/profile', authenticateUser, requireApprovedUser, getFaceProfile);
router.delete('/face/profile', authenticateUser, requireApprovedUser, deleteFaceProfile);
router.post('/face/toggle', authenticateUser, requireApprovedUser, toggleAntiSnatch);
router.post('/face/unlock-password', authenticateUser, requireApprovedUser, unlockWithPassword);

export default router;
