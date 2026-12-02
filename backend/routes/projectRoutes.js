import express from 'express';
import { createProject, getProjects, deleteProject, toggleScreenshotProtection } from '../controllers/projectController.js';
import { authenticateUser, requireApprovedUser } from '../middleware/auth.js';

const router = express.Router();

router.use(authenticateUser, requireApprovedUser);

router.post('/', createProject);
router.get('/', getProjects);
router.delete('/:id', deleteProject);
router.put('/:id/screenshot-protection', toggleScreenshotProtection);

export default router;
