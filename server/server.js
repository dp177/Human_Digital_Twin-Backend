require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

// Import modular components
const connectDB = require('./config/db');
const twinRoutes = require('./routes/twinRoutes');
const { startTwinSimulation } = require('./controllers/twinController');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 4000;

// --- CONFIGURATION ---
connectDB(); 

// Middleware
// Allow configuring the frontend origin via env var. Defaults to localhost:3000 for local dev.
const FRONTEND_ORIGIN = process.env.FRONTEND_URL || process.env.FRONTEND_ORIGIN || 'http://localhost:3000';

// Configure CORS to allow the frontend to send Authorization header and credentials
app.use(cors({
    origin: FRONTEND_ORIGIN,
    methods: ['GET','POST','PUT','DELETE','OPTIONS'],
    allowedHeaders: ['Content-Type','Authorization'],
    credentials: true
}));

// Note: OPTIONS preflight is handled by the global CORS middleware and
// a lightweight fallback below. Avoid adding an app.options wildcard
// handler that some path-to-regexp versions choke on.

// Also add a lightweight middleware to echo CORS headers for clarity
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', FRONTEND_ORIGIN);
    res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    // Allow credentials if requested
    res.header('Access-Control-Allow-Credentials', 'true');
    // Log origin for debugging when in development
    if (process.env.NODE_ENV !== 'production') {
        console.log('Incoming request origin:', req.headers.origin, '-> allowed:', FRONTEND_ORIGIN, req.method, req.url);
    }
    next();
});

// Lightweight fallback for OPTIONS in case any middleware misses it
app.use((req, res, next) => {
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
});

// Body parsing
app.use(express.json());

// Socket.IO Setup (apply same CORS policy)
const socketServer = new Server(server, {
    cors: {
        origin: FRONTEND_ORIGIN,
        methods: ['GET','POST'],
        credentials: true,
        allowedHeaders: ['Content-Type','Authorization']
    }
});
// expose socket instance to route handlers via app
app.set('io', socketServer);

// --- ROUTES ---
// All API routes are prefixed with /api
app.use('/api', twinRoutes); 

// --- CONTROLLERS: REAL-TIME & SETUP ---



// Socket.IO Connection Handling
socketServer.on('connection', (socket) => {
    // CRITICAL STEP: Client registers their user ID for private communication
    socket.on('registerUser', (userId) => {
        socket.join(userId); 
        console.log(`User ${userId} connected and joined private room.`);
    });
    
    socket.on('disconnect', () => {
        console.log('User disconnected.');
    });
});

// Start the core simulation loop
startTwinSimulation(socketServer);

// --- START SERVER ---
server.listen(PORT, () => {
    console.log(`Digital Twin Server running on port ${PORT}.`);
    console.log(`Allowed FRONTEND_ORIGIN: ${FRONTEND_ORIGIN}`);
});
