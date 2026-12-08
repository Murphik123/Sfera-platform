const Settings = require('../models/Settings');

module.exports = async (req, res, next) => {
  // Пропускаем админку и авторизацию, чтобы админ мог зайти
  if (req.originalUrl.startsWith('/api/admin') || req.originalUrl.startsWith('/api/auth')) {
    return next();
  }
  
  try {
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
