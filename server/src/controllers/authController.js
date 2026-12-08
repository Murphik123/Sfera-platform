const { provisionD1Mailbox } = require('../services/mailService');
// src/controllers/authController.js
const crypto = require('crypto');
const User = require('../models/User');
const Account = require('../models/Account');
const Wallet = require('../models/Wallet');
const { generateToken } = require('../utils/jwt');
const redisClient = require('../config/redis');
const { sendRegistrationConfirm, sendPasswordReset, buildMailboxAddress } = require('../services/mailService');

async function resolveRoleForNewUser(email) {
    const adminEmails = String(process.env.ADMIN_EMAILS || '')
        .split(',')
        .map(e => e.trim().toLowerCase())
        .filter(Boolean);

    if (adminEmails.includes(String(email).toLowerCase())) return 'admin';

    const adminExists = await User.exists({ role: 'admin' });
    return adminExists ? 'user' : 'admin';
}

exports.register = async (req, res) => {
    try {
        // Проверка на режим обслуживания и регистрацию
        const Settings = require('../models/Settings');
        const globalSettings = await Settings.findOne({ key: 'global' });
        if (globalSettings && globalSettings.maintenanceMode) {
            return res.status(503).json({ message: 'Платформа на техобслуживании.' });
        }
        if (globalSettings && globalSettings.registrationEnabled === false) {
            return res.status(403).json({ message: 'Регистрация новых пользователей временно приостановлена.' });
        }

        const { username, email, password } = req.body;

        if (!username || !email || !password) {
            return res.status(400).json({ message: 'Укажите логин, email и пароль' });
        }

        const mailboxAddress = buildMailboxAddress(username);
        if (!mailboxAddress) {
            return res.status(400).json({
                message: 'Логин должен содержать 2-30 латинских букв, цифр, точек или дефисов и не быть системным'
            });
        }

        const existing = await User.findOne({
            $or: [
                { email: email.toLowerCase() },
                { username: new RegExp(`^${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
                { mailbox: mailboxAddress }
            ]
        });

        if (existing) {
            return res.status(400).json({
                message: 'Пользователь с таким email, логином или почтовым ящиком уже существует'
            });
        }

        const confirmToken = crypto.randomBytes(32).toString('hex');

        const user = new User({
            username,
            email: email.toLowerCase(),
            password,
            role: await resolveRoleForNewUser(email),
            mailbox: mailboxAddress,
            mailboxStatus: 'active',
            emailVerified: false,
            emailConfirmToken: confirmToken,
            emailConfirmExpires: new Date(Date.now() + 24 * 60 * 60 * 1000)
        });

        await user.save();

try {
  const d1Box = await provisionD1Mailbox({
    username: user.username || username,
    displayName: user.name || user.username || username,
    passwordHash: user.password || password
  });
  console.log('[register] D1 mailbox provisioned', {
    userId: String(user._id),
    username: user.username,
    mailbox: d1Box.mailbox,
    mailboxId: d1Box.mailboxId,
    addressId: d1Box.addressId,
    alreadyExists: d1Box.alreadyExists
  });
  if (user.mailboxStatus !== 'active') {
    user.mailboxStatus = 'active';
    await user.save();
  }
} catch (d1Err) {
  console.error('[register] D1 mailbox provisioning failed', {
    userId: String(user._id),
    username: user.username,
    mailbox: user.mailbox,
    message: d1Err.message,
    stack: d1Err.stack
  });
  user.mailboxStatus = 'pending';
  try { await user.save(); } catch (_) {}
}


        try { await new Account({ userId: user._id }).save(); } catch (e) {}
        try { await new Wallet({ userId: user._id }).save(); } catch (e) {}

        const emailLang = ['tm', 'ru', 'en'].includes(req.body.lang) ? req.body.lang : 'tm';
        try {
            await sendRegistrationConfirm({
                email: user.email,
                username: user.username,
                token: confirmToken,
                lang: emailLang
            });
        } catch (mailErr) {
            console.error('⚠️ Failed to send confirmation email:', mailErr.message);
        }

        const token = generateToken(user._id);
        try { await redisClient.set(`session:${user._id}`, token); } catch (e) {}

        const io = req.app && req.app.get('io');
        if (io) {
            io.emit('user_registered', {
                id: String(user._id),
                _id: String(user._id),
                username: user.username,
                mailbox: user.mailbox,
                avatar: user.avatar || '',
                online: false
            });
        }

        res.status(201).json({
            message: 'Пользователь успешно зарегистрирован. Проверьте почту для подтверждения.',
            needEmailConfirm: true,
            token,
            user: {
                id: user._id,
                username: user.username,
                email: user.email,
                mailbox: user.mailbox,
                emailVerified: false,
                role: user.role
            }
        });
    } catch (error) {
        console.error('❌ Registration error:', error);
        res.status(500).json({ message: 'Ошибка при регистрации', error: error.message });
    }
};

exports.login = async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            return res.status(400).json({ message: 'Укажите email и пароль' });
        }

        const identifier = String(email).trim().toLowerCase();
        const user = await User.findOne({
            $or: [{ email: identifier }, { mailbox: identifier }]
        });

        if (!user) {
            return res.status(401).json({ message: 'Неверный email или пароль' });
        }

        if (user.isBlocked) {
            return res.status(403).json({ message: 'Аккаунт заблокирован' });
        }

        const match = await user.comparePassword(password);
        if (!match) {
            return res.status(401).json({ message: 'Неверный email или пароль' });
        }

        if (!user.mailbox) {
            const generated = buildMailboxAddress(user.username);
            if (generated) {
                const taken = await User.exists({ mailbox: generated });
                if (!taken) {
                    user.mailbox = generated;
                    user.mailboxStatus = 'active';
                    await user.save();
                }
            }
        }

        const token = generateToken(user._id);
        try { await redisClient.set(`session:${user._id}`, token); } catch (e) {}

        res.json({
            token,
            user: {
                id: user._id,
                username: user.username,
                email: user.email,
                mailbox: user.mailbox || null,
                emailVerified: Boolean(user.emailVerified),
                role: user.role || 'user',
                avatar: user.avatar || ''
            }
        });
    } catch (error) {
        console.error('❌ Login error:', error);
        res.status(500).json({ message: 'Ошибка при входе', error: error.message });
    }
};

exports.logout = async (req, res) => {
    try {
        if (req.userId) await redisClient.del(`session:${req.userId}`);
        res.json({ message: 'Успешный выход из системы' });
    } catch (error) {
        res.status(500).json({ message: 'Ошибка при выходе', error: error.message });
    }
};

exports.getMe = async (req, res) => {
    try {
        res.json({
            user: {
                id: req.user._id,
                username: req.user.username,
                email: req.user.email,
                mailbox: req.user.mailbox || null,
                emailVerified: Boolean(req.user.emailVerified),
                role: req.user.role,
                avatar: req.user.avatar || ''
            }
        });
    } catch (error) {
        res.status(500).json({ message: 'Ошибка при получении профиля', error: error.message });
    }
};

exports.confirmEmail = async (req, res) => {
    try {
        const token = req.query.token || req.body.token;
        if (!token) {
            return res.status(400).json({ success: false, message: 'Токен отсутствует' });
        }
        const user = await User.findOne({
            emailConfirmToken: token,
            emailConfirmExpires: { $gt: new Date() }
        });
        if (!user) {
            return res.status(400).json({ success: false, message: 'Ссылка недействительна или устарела' });
        }
        user.emailVerified = true;
        user.emailConfirmToken = null;
        user.emailConfirmExpires = null;
        await user.save();
        return res.json({ success: true, message: 'Email успешно подтверждён' });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Ошибка подтверждения', error: error.message });
    }
};

exports.forgotPassword = async (req, res) => {
    try {
        const identifier = String(req.body.email || '').trim().toLowerCase();
        if (!identifier) {
            return res.status(400).json({ success: false, message: 'Укажите email или @dtm.tm адрес' });
        }

        const user = await User.findOne({
            $or: [{ email: identifier }, { mailbox: identifier }]
        });

        if (!user) {
            return res.json({
                success: true,
                message: 'Если аккаунт существует, инструкция отправлена на привязанный email.'
            });
        }

        const resetToken = crypto.randomBytes(32).toString('hex');
        user.resetPasswordToken = resetToken;
        user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000);
        await user.save();

        const emailLang = ['tm', 'ru', 'en'].includes(req.body.lang) ? req.body.lang : 'tm';
        await sendPasswordReset({
            email: user.email,
            username: user.username,
            token: resetToken,
            lang: emailLang
        });

        return res.json({
            success: true,
            message: 'Инструкция по восстановлению пароля отправлена на email.'
        });
    } catch (error) {
        console.error('❌ forgotPassword error:', error);
        return res.status(500).json({ success: false, message: 'Ошибка отправки письма', error: error.message });
    }
};

exports.resetPassword = async (req, res) => {
    try {
        const token = String(req.body.token || '').trim();
        const newPassword = String(req.body.password || '');

        if (!token || newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Некорректный токен или пароль короче 6 символов'
            });
        }

        const user = await User.findOne({
            resetPasswordToken: token,
            resetPasswordExpires: { $gt: new Date() }
        });

        if (!user) {
            return res.status(400).json({
                success: false,
                message: 'Ссылка для сброса пароля недействительна или устарела'
            });
        }

        user.password = newPassword;
        user.resetPasswordToken = null;
        user.resetPasswordExpires = null;
        await user.save();

        try { await redisClient.del(`session:${user._id}`); } catch (e) {}

        return res.json({ success: true, message: 'Пароль успешно изменён' });
    } catch (error) {
        console.error('❌ resetPassword error:', error);
        return res.status(500).json({ success: false, message: 'Ошибка сброса пароля', error: error.message });
    }
};
