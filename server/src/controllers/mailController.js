// src/controllers/mailController.js
const { Readable } = require('stream');
const mongoose = require('mongoose');
const Mail = require('../models/Mail');
const User = require('../models/User');
const { sendMail: sendResendMail, FROM, MAIL_DOMAIN, queryD1 } = require('../services/mailService');

function getMailBucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'mail_attachments'
  });
}

async function saveBufferToGridFS({ buffer, filename, mimeType }) {
  const bucket = getMailBucket();
  return new Promise((resolve, reject) => {
    const uploadStream = bucket.openUploadStream(filename, {
      contentType: mimeType || 'application/octet-stream'
    });
    Readable.from(buffer)
      .pipe(uploadStream)
      .on('error', reject)
      .on('finish', () => {
        resolve({
          fileId: uploadStream.id,
          filename,
          originalName: filename,
          mimeType: mimeType || 'application/octet-stream',
          size: buffer.length,
          url: `/api/mail/files/${uploadStream.id}`
        });
      });
  });
}

function formatMail(mail, currentUserId) {
  const from = mail.from || {};
  const to = mail.to || {};
  const isSent = from._id
    ? String(from._id) === String(currentUserId)
    : (from && String(from) === String(currentUserId));

  return {
    id: String(mail._id),
    from: from.username || mail.externalFromName || mail.externalFrom || '',
    fromEmail: from.mailbox || from.email || mail.externalFrom || '',
    to: to.username || mail.externalTo || '',
    toEmail: to.mailbox || to.email || mail.externalTo || '',
    subject: mail.subject,
    body: mail.body,
    html: mail.html || '',
    attachments: Array.isArray(mail.attachments) ? mail.attachments : [],
    isExternal: Boolean(mail.isExternal),
    date: mail.createdAt,
    unread: isSent ? false : !mail.read,
    folder: isSent ? 'sent' : 'inbox',
    server: true
  };
}

async function findRecipient(value) {
  const v = String(value || '').trim();
  if (!v) return null;
  const lower = v.toLowerCase();
  const domainSuffix = `@${MAIL_DOMAIN}`;
  const local = lower.endsWith(domainSuffix)
    ? lower.slice(0, -domainSuffix.length)
    : null;

  const queries = [
    { mailbox: lower },
    { username: v }
  ];
  if (local) {
    queries.push({ username: new RegExp(`^${local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
  }

  return User.findOne({ $or: queries }).select('username email mailbox');
}

exports.downloadAttachment = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.fileId)) {
      return res.status(400).json({ success: false, message: 'Invalid file id' });
    }
    const fileId = new mongoose.Types.ObjectId(req.params.fileId);
    const bucket = getMailBucket();
    const files = await bucket.find({ _id: fileId }).toArray();
    if (!files || !files.length) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    const fileDoc = files[0];
    res.setHeader('Content-Type', fileDoc.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileDoc.filename)}`);
    bucket.openDownloadStream(fileId).pipe(res);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.sendMail = async (req, res) => {
  try {
    const { to, subject, html } = req.body;
    const body = String(req.body.body || req.body.text || '').trim();

    if (!to || !subject || !body) {
      return res.status(400).json({ success: false, message: 'Recipient, subject and text are required.' });
    }

    const uploadedFiles = Array.isArray(req.files) ? req.files : [];
    const savedAttachments = [];
    for (const file of uploadedFiles) {
      const decodedName = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const stored = await saveBufferToGridFS({
        buffer: file.buffer,
        filename: decodedName,
        mimeType: file.mimetype
      });
      savedAttachments.push(stored);
    }

    const recipient = await findRecipient(to);

    if (!recipient) {
      const targetEmail = String(to).trim().toLowerCase();
      if (!targetEmail.includes('@')) {
        return res.status(404).json({ success: false, message: 'Recipient is not registered in Sfera.' });
      }

      const sender = await User.findById(req.userId).select('mailbox username email');
      const senderFrom = sender?.mailbox
        ? `${sender.username} <${sender.mailbox}>`
        : FROM;

      const resendAttachments = uploadedFiles.map((file) => ({
        filename: Buffer.from(file.originalname, 'latin1').toString('utf8'),
        content: file.buffer
      }));

      const externalResult = await sendResendMail({
        to: targetEmail,
        subject: String(subject).trim().slice(0, 300),
        html: html || `<p>${body.replace(/\n/g, '<br>')}</p>`,
        text: body,
        from: senderFrom,
        replyTo: sender?.mailbox || undefined,
        attachments: resendAttachments
      });

      if (!externalResult || externalResult.error || externalResult.skipped) {
        return res.status(502).json({
          success: false,
          message: externalResult?.error?.message || 'External mail delivery failed.'
        });
      }

      const sentMail = await Mail.create({
        from: req.userId,
        to: null,
        externalTo: targetEmail,
        isExternal: true,
        resendId: externalResult.data?.id || externalResult.id || null,
        subject: String(subject).trim().slice(0, 300),
        body: body.slice(0, 20000),
        html: html || '',
        attachments: savedAttachments,
        read: true
      });

      const populatedSent = await Mail.findById(sentMail._id).populate('from', 'username email mailbox');
      return res.status(201).json({
        success: true,
        external: true,
        mail: formatMail(populatedSent, req.userId)
      });
    }

    const mail = await Mail.create({
      from: req.userId,
      to: recipient._id,
      subject: String(subject).trim().slice(0, 300),
      body: body.slice(0, 20000),
      html: html || '',
      attachments: savedAttachments
    });

    const populated = await Mail.findById(mail._id)
      .populate('from', 'username email mailbox')
      .populate('to', 'username email mailbox');

    const io = req.app.get('io');
    if (io) {
      io.to(String(recipient._id)).emit('new_mail', formatMail(populated, recipient._id));
    }

    return res.status(201).json({ success: true, mail: formatMail(populated, req.userId) });
  } catch (error) {
    console.error('Ошибка при отправке почты:', error);
    return res.status(500).json({ success: false, message: 'Failed to send email.', error: error.message });
  }
};

exports.receiveInbound = async (req, res) => {
  try {
    const expectedSecret = process.env.RESEND_WEBHOOK_SECRET;
    if (expectedSecret) {
      const provided = req.query.secret || req.headers['x-webhook-secret'];
      if (provided !== expectedSecret) {
        return res.status(401).json({ success: false, message: 'Invalid webhook secret' });
      }
    }

    const eventData = req.body?.data || req.body || {};
    const emailId = eventData.email_id || eventData.id || null;
    const rawFrom = String(eventData.from || '');
    const rawToList = Array.isArray(eventData.to) ? eventData.to : [eventData.to].filter(Boolean);

    if (!rawFrom || !rawToList.length) {
      return res.status(400).json({ success: false, message: 'Missing from/to in inbound payload' });
    }

    const fromMatch = rawFrom.match(/^(?:"?([^"<]+)"?\s*)?<?([^<>]+@[^<>]+)>?$/);
    const senderName = fromMatch && fromMatch[1] ? fromMatch[1].trim() : '';
    const senderEmail = (fromMatch && fromMatch[2] ? fromMatch[2] : rawFrom).trim().toLowerCase();

    const subject = String(eventData.subject || '(Без темы)').trim().slice(0, 300);
    let textBody = String(eventData.text || '').trim();
    let htmlBody = String(eventData.html || '');

    if ((!textBody && !htmlBody) && emailId && process.env.RESEND_API_KEY) {
      try {
        const detailRes = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }
        });
        if (detailRes.ok) {
          const detail = await detailRes.json();
          textBody = String(detail.text || '').trim();
          htmlBody = String(detail.html || '');
        }
      } catch (e) {
        console.warn('Resend inbound detail fetch skipped:', e.message);
      }
    }

    if (!textBody && htmlBody) {
      textBody = htmlBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    const inboundAttachments = [];
    if (Array.isArray(eventData.attachments) && eventData.attachments.length > 0) {
      for (const att of eventData.attachments) {
        try {
          let buf = null;
          if (att?.content) {
            buf = Buffer.from(att.content, 'base64');
          } else if (att?.id && emailId && process.env.RESEND_API_KEY) {
            const attMetaRes = await fetch(
              `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(att.id)}`,
              { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } }
            );
            if (attMetaRes.ok) {
              const attMeta = await attMetaRes.json();
              if (attMeta.download_url) {
                const fileBin = await fetch(attMeta.download_url);
                if (fileBin.ok) buf = Buffer.from(await fileBin.arrayBuffer());
              }
            }
          }
          if (buf && att?.filename) {
            const stored = await saveBufferToGridFS({
              buffer: buf,
              filename: att.filename,
              mimeType: att.content_type || 'application/octet-stream'
            });
            inboundAttachments.push(stored);
          }
        } catch (attErr) {
          console.warn('Inbound attachment save skipped:', attErr.message);
        }
      }
    }

    let deliveredCount = 0;
    const io = req.app.get('io');

    for (const rawRecipient of rawToList) {
      const addrMatch = String(rawRecipient).match(/<([^<>]+@[^<>]+)>/);
      const targetAddr = (addrMatch ? addrMatch[1] : String(rawRecipient)).trim().toLowerCase();

      const recipientUser = await findRecipient(targetAddr);
      if (!recipientUser) continue;

      const inboundMail = await Mail.create({
        from: null,
        to: recipientUser._id,
        externalFrom: senderEmail,
        externalFromName: senderName,
        externalTo: targetAddr,
        isExternal: true,
        resendId: emailId,
        subject,
        body: textBody.slice(0, 20000) || '(Пустое сообщение)',
        html: htmlBody.slice(0, 50000),
        attachments: inboundAttachments,
        read: false
      });

      const populated = await Mail.findById(inboundMail._id).populate('to', 'username email mailbox');
      if (io) {
        io.to(String(recipientUser._id)).emit('new_mail', formatMail(populated, recipientUser._id));
      }
      deliveredCount++;
    }

    return res.status(200).json({ success: true, delivered: deliveredCount });
  } catch (error) {
    console.error('❌ Inbound mail error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getMails = async (req, res) => {
  try {
    // 1. Получаем письма из MongoDB (внутренние и отправленные)
    const mongoMails = await Mail.find({
      $or: [
        { to: req.userId, deletedByRecipient: { $ne: true } },
        { from: req.userId, deletedBySender: { $ne: true } }
      ]
    })
      .populate('from', 'username email mailbox')
      .populate('to', 'username email mailbox')
      .sort({ createdAt: -1 })
      .limit(500);

    const formattedMongo = mongoMails.map((m) => formatMail(m, req.userId));

    // 2. Получаем письма из Cloudflare D1
    let formattedD1 = [];
    try {
      const user = await User.findById(req.userId).select('mailbox');
      if (user && user.mailbox) {
        const d1Rows = await queryD1(
          `SELECT m.id, m.from_addr, m.from_name, m.subject, m.sent_at, m.is_read, b.text, b.html 
           FROM messages m 
           LEFT JOIN message_bodies b ON m.id = b.message_id 
           WHERE m.delivered_to = ? AND m.direction = 'in' AND m.status != 'trashed'
           ORDER BY m.sent_at DESC LIMIT 100`,
          [user.mailbox]
        );

        formattedD1 = d1Rows.map((row) => ({
          id: `d1_${row.id}`, // Префикс для D1
          from: row.from_name || row.from_addr,
          fromEmail: row.from_addr,
          to: user.mailbox,
          toEmail: user.mailbox,
          subject: row.subject || '(Без темы)',
          body: row.text || '',
          html: row.html || '',
          attachments: [],
          isExternal: true,
          date: new Date(row.sent_at).toISOString(),
          unread: !row.is_read,
          folder: 'inbox',
          server: true
        }));
      }
    } catch (d1Error) {
      console.error('⚠️ Ошибка при получении писем из D1:', d1Error.message);
    }

    // 3. Объединяем и сортируем по дате (сначала новые)
    const allMails = [...formattedMongo, ...formattedD1].sort(
      (a, b) => new Date(b.date) - new Date(a.date)
    );

    res.json({ success: true, mails: allMails });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.markRead = async (req, res) => {
  try {
    const { id } = req.params;

    // Если это письмо из D1
    if (id.startsWith('d1_')) {
      const d1Id = id.replace('d1_', '');
      const user = await User.findById(req.userId).select('mailbox');
      if (user && user.mailbox) {
        await queryD1('UPDATE messages SET is_read = 1 WHERE id = ? AND delivered_to = ?', [d1Id, user.mailbox]);
      }
      return res.json({ success: true });
    }

    // Если из MongoDB
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ success: false });
    await Mail.updateOne({ _id: id, to: req.userId }, { read: true });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.deleteMail = async (req, res) => {
  try {
    const { id } = req.params;

    // Если это письмо из D1
    if (id.startsWith('d1_')) {
      const d1Id = id.replace('d1_', '');
      const user = await User.findById(req.userId).select('mailbox');
      if (user && user.mailbox) {
        await queryD1('UPDATE messages SET status = "trashed" WHERE id = ? AND delivered_to = ?', [d1Id, user.mailbox]);
      }
      return res.json({ success: true });
    }

    // Если из MongoDB
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ success: false });
    const mail = await Mail.findById(id);
    if (!mail) return res.status(404).json({ success: false });
    if (mail.to && String(mail.to) === String(req.userId)) mail.deletedByRecipient = true;
    else if (mail.from && String(mail.from) === String(req.userId)) mail.deletedBySender = true;
    else return res.status(403).json({ success: false });
    await mail.save();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
