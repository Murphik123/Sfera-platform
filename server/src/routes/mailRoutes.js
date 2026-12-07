// src/routes/mailRoutes.js
const express = require('express');
const multer = require('multer');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const mailController = require('../controllers/mailController');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 5 }
});

router.post('/inbound', mailController.receiveInbound);
router.get('/files/:fileId', mailController.downloadAttachment);

router.use(authMiddleware);

router.get('/', mailController.getMails);
router.post('/send', upload.array('attachments', 5), mailController.sendMail);
router.put('/:id/read', mailController.markRead);
router.delete('/:id', mailController.deleteMail);

module.exports = router;
