const Settings = require('../models/Settings');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

module.exports = async (req, res, next) => {
  // 1. Пропускаем статику и страницы (HTML)
  if (!req.originalUrl.startsWith('/api/')) return next();

  try {
    // 2. Проверяем токен на наличие роли admin
    const authHeader = req.header('Authorization');
    if (authHeader) {
      const token = authHeader.replace('Bearer ', '');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.userId || decoded.id || decoded._id);
      if (user && user.role === 'admin') {
        return next(); // Админ проходит всегда
      }
    }
  } catch (e) {
    // Игнорируем ошибку токена, идем дальше
  }

  // 3. Пропускаем логин/регистрацию, чтобы можно было войти
  if (req.originalUrl.startsWith('/api/auth')) {
    return next();
  }

  try {
    // 4. Проверяем режим обслуживания в базе
    const settings = await Settings.findOne({ key: 'global' });
    if (settings && settings.maintenanceMode) {
      return res.status(503).json({ 
        success: false, 
        message: 'Платформа находится на техническом обслуживании. Попробуйте позже.' 
      });
    }
  } catch (e) {
    console.error('Ошибка проверки режима обслуживания:', e);
  }
  
  next();
};
