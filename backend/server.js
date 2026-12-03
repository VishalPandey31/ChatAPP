import express from "express";
import http from "http";
import https from "https";
import { Server } from "socket.io";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import projectRoutes from './routes/projectRoutes.js';
import notificationRoutes from './routes/NotificationRoutes.js';
import { socketHandler } from './socket/index.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1); // Respect Render reverse proxy for accurate per-IP rate limiting
const server = http.createServer(app);

// --------------------------------------------------
// Security: HTTP Headers (Helmet)
// --------------------------------------------------
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: false, // Prevents CORS from being blocked on APIs
  crossOriginOpenerPolicy: false // Allows popup/auth flows
}));

const allowedOrigins = [
  process.env.FRONTEND_URL,
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  "https://menifestation.surge.sh",
  "http://menifestation.surge.sh"
].filter(Boolean);

// --------------------------------------------------
// CORS — Strict origin list
// --------------------------------------------------
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(cookieParser());

// --------------------------------------------------
// Rate Limiting
// --------------------------------------------------
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minute window
  max: 5000,                   // Max 5000 requests per window per IP globally
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,                   // Strict: 20 attempts per 15 minutes on auth routes
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many authentication attempts. Please wait 15 minutes.' }
});

app.use(globalLimiter);
app.use('/api/auth/admin/login', authLimiter);
app.use('/api/auth/user/login', authLimiter);
app.use('/api/auth/admin/register', authLimiter);
app.use('/api/auth/face/unlock-password', authLimiter);
app.use('/api/auth/keys/backup', authLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/notifications', notificationRoutes);

const io = new Server(server, {
  maxHttpBufferSize: 5e7, // 50 MB for media (images and encrypted videos)
  cors: {
    origin: allowedOrigins,
    credentials: true,
  }
});

app.set('io', io);
socketHandler(io);

app.get("/", (req, res) => {
  res.send("API is running...");
});

// Lightweight health endpoint for frontend pre-warming and monitoring
app.get("/api/health", (req, res) => {
  const dbState = mongoose.connection.readyState; // 0=disconnected, 1=connected, 2=connecting, 3=disconnecting
  res.status(dbState === 1 ? 200 : 503).json({
    status: dbState === 1 ? "ok" : "degraded",
    db: dbState === 1 ? "connected" : "unavailable",
    uptime: Math.floor(process.uptime()),
  });
});

const PORT = process.env.PORT || 5000;

mongoose.connect(process.env.MONGODB_URI)
  .then(() => {
    console.log("MongoDB connected");
    server.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);

      // Self-ping every 4 minutes to keep Render backend awake (Render sleeps after 15 min of inactivity)
      const RENDER_URL = process.env.RENDER_EXTERNAL_URL || "https://chatapp-cwdk.onrender.com";
      setInterval(() => {
        https.get(`${RENDER_URL}/api/health`, (res) => {
          console.log(`[Self-Ping] awake check: ${res.statusCode}`);
        }).on('error', (err) => {
          console.error('[Self-Ping] error:', err.message);
        });
      }, 4 * 60 * 1000); // 4 minutes (well within the 15-minute Render sleep window)
    });
  })
  .catch(err => {
    console.error("MongoDB connection error:", err);
  });
