const jwt = require('jsonwebtoken');

const protect = (req, res, next) => {
    let token;

    // Check for 'Bearer' token in the Authorization header
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        try {
            // Get token from header (removes 'Bearer ')
            token = req.headers.authorization.split(' ')[1];

            // Verify token
            const decoded = jwt.verify(token, process.env.JWT_SECRET);

            // Attach user info (userId and role) to the request object
            req.user = { userId: decoded.userId, role: decoded.role };

            next();
        } catch (error) {
            console.error('JWT Token verification failed:', error);
            // Send 401 Unauthorized if token is invalid or expired
            return res.status(401).json({ message: 'Not authorized, token failed or expired.' });
        }
    }

    if (!token) {
        // Send 401 Unauthorized if no token is found
        return res.status(401).json({ message: 'Not authorized, no token provided.' });
    }
};

module.exports = protect;
