const express = require('express');
const router = express.Router();

const {
    register,
    login,
    logout,
    getMe,
    confirmEmail,
    forgotPassword,
    resetPassword
} = require('../controllers/authController');

const { authMiddleware } = require('../middleware/auth');

router.post('/login', login);
router.post('/register', register);
router.get('/confirm-email', confirmEmail);
router.post('/confirm-email', confirmEmail);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password', resetPassword);

router.get('/me', authMiddleware, getMe);
router.post('/logout', authMiddleware, logout);

module.exports = router;
