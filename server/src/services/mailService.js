// server/src/services/mailService.js
const { Resend } = require('resend');

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

const MAIL_DOMAIN = (process.env.MAIL_DOMAIN || 'dtm.tm').toLowerCase();
const FROM = process.env.MAIL_FROM || `Sfera <sfera@${MAIL_DOMAIN}>`;

const RESERVED_MAILBOXES = new Set([
  'admin', 'administrator', 'sfera', 'support', 'info', 'help',
  'noreply', 'no-reply', 'postmaster', 'webmaster', 'security', 'root', 'billing', 'gov'
]);

function buildMailboxAddress(username) {
  const clean = String(username || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 30);

  if (!clean || clean.length < 2 || RESERVED_MAILBOXES.has(clean)) {
    return null;
  }
  return `${clean}@${MAIL_DOMAIN}`;
}

const templates = {
  tm: {
    subject: 'Sfera — e-poçtaňyzy tassyklamaly',
    greeting: (name) => `Salam, ${name}!`,
    body: 'Sfera platformasyna hasaba alyndyňyz. Hasabyňyzy işjeňleşdirmek üçin aşakdaky düwmä basyň:',
    button: 'E-poçtany tassyklamak',
    ignore: 'Eger siz hasaba alynmadyk bolsaňyz, bu haty äsgermän goýuň.',
    footer: 'Sfera — Türkmenistanyň Bitewi Sanly Platformasy',
    expire: 'Bu baglanyşyk 24 sagatlyk hereket edýär.',
    resetSubject: 'Sfera — paroly dikeltmek',
    resetBody: 'Hasabyňyzyň parolyny täzelemek üçin aşakdaky düwmä basyň:',
    resetButton: 'Paroly täzelemek',
    resetExpire: 'Bu baglanyşyk 1 sagatlyk hereket edýär.'
  },
  ru: {
    subject: 'Sfera — подтвердите ваш email',
    greeting: (name) => `Здравствуйте, ${name}!`,
    body: 'Вы успешно зарегистрировались на платформе Sfera. Чтобы активировать аккаунт, нажмите кнопку ниже:',
    button: 'Подтвердить email',
    ignore: 'Если вы не регистрировались, просто проигнорируйте это письмо.',
    footer: 'Sfera — Единая цифровая платформа Туркменистана',
    expire: 'Ссылка действительна 24 часа.',
    resetSubject: 'Sfera — восстановление пароля',
    resetBody: 'Для установки нового пароля для вашего аккаунта нажмите кнопку ниже:',
    resetButton: 'Сбросить пароль',
    resetExpire: 'Ссылка действительна 1 час.'
  },
  en: {
    subject: 'Sfera — confirm your email',
    greeting: (name) => `Hello, ${name}!`,
    body: 'You have successfully registered on the Sfera platform. To activate your account, click the button below:',
    button: 'Confirm email',
    ignore: 'If you did not sign up, please ignore this email.',
    footer: 'Sfera — Unified Digital Platform of Turkmenistan',
    expire: 'This link is valid for 24 hours.',
    resetSubject: 'Sfera — password reset',
    resetBody: 'Click the button below to set a new password for your account:',
    resetButton: 'Reset password',
    resetExpire: 'This link is valid for 1 hour.'
  }
};

function buildActionHtml({ username, actionUrl, bodyText, buttonText, expireText, lang = 'tm' }) {
  const t = templates[lang] || templates.tm;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0b1220;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:560px;margin:40px auto;background:#111827;border-radius:16px;overflow:hidden;border:1px solid #1f2937;">
    <div style="padding:28px 32px;background:linear-gradient(135deg,#0ea5e9,#2563eb);">
      <h1 style="margin:0;color:#fff;font-size:22px;">Sfera</h1>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.85);font-size:13px;">Milli Sanly Platforma</p>
    </div>
    <div style="padding:32px;">
      <p style="color:#e5e7eb;font-size:16px;margin:0 0 12px;">${t.greeting(username)}</p>
      <p style="color:#9ca3af;font-size:15px;line-height:1.6;margin:0 0 28px;">${bodyText}</p>
      <a href="${actionUrl}" style="display:inline-block;background:#0ea5e9;color:#fff;text-decoration:none;padding:14px 28px;border-radius:10px;font-weight:600;font-size:15px;">${buttonText}</a>
      <p style="color:#6b7280;font-size:13px;line-height:1.5;margin:28px 0 0;">${expireText}</p>
      <p style="color:#6b7280;font-size:13px;line-height:1.5;margin:8px 0 0;">${t.ignore}</p>
    </div>
    <div style="padding:18px 32px;border-top:1px solid #1f2937;color:#6b7280;font-size:12px;">${t.footer}</div>
  </div>
</body></html>`;
}

async function sendMail({ to, subject, html, text, from, replyTo, attachments }) {
  if (!resend) {
    console.warn('[mailService] RESEND_API_KEY not set — email skipped');
    return { skipped: true };
  }
  const payload = {
    from: from || FROM,
    to: Array.isArray(to) ? to : [to],
    subject,
    html,
    text: text || undefined
  };
  if (replyTo) payload.reply_to = replyTo;
  if (Array.isArray(attachments) && attachments.length > 0) {
    payload.attachments = attachments;
  }
  return resend.emails.send(payload);
}

async function sendRegistrationConfirm({ email, username, token, lang = 'tm' }) {
  const baseUrl = process.env.FRONTEND_URL || process.env.APP_URL || 'https://sfera-platform-1.onrender.com';
  const confirmUrl = `${baseUrl}/confirm-email.html?token=${encodeURIComponent(token)}`;
  const t = templates[lang] || templates.tm;
  return sendMail({
    to: email,
    subject: t.subject,
    html: buildActionHtml({
      username,
      actionUrl: confirmUrl,
      bodyText: t.body,
      buttonText: t.button,
      expireText: t.expire,
      lang
    })
  });
}

async function sendPasswordReset({ email, username, token, lang = 'tm' }) {
  const baseUrl = process.env.FRONTEND_URL || process.env.APP_URL || 'https://sfera-platform-1.onrender.com';
  const resetUrl = `${baseUrl}/reset-password.html?token=${encodeURIComponent(token)}`;
  const t = templates[lang] || templates.tm;
  return sendMail({
    to: email,
    subject: t.resetSubject,
    html: buildActionHtml({
      username,
      actionUrl: resetUrl,
      bodyText: t.resetBody,
      buttonText: t.resetButton,
      expireText: t.resetExpire,
      lang
    })
  });
}


const D1_DOMAIN_ID = Number(process.env.CLOUDFLARE_D1_DOMAIN_ID || 123604894304887);

async function queryD1(sql, params = []) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const dbId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;

  if (!accountId || !dbId || !apiToken) {
    throw new Error('Missing CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, or CLOUDFLARE_API_TOKEN');
  }

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}/query`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ sql, params })
  });

  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(`D1 query failed: ${JSON.stringify(data.errors || data)}`);
  }
  const first = data.result?.[0];
  if (first && first.success === false) {
    throw new Error(`D1 statement failed: ${JSON.stringify(first)}`);
  }
  return first?.results || [];
}

function generateNumericId() {
  const base = 123600000000000n;
  const offset = BigInt(Math.floor(Math.random() * 3999999999999));
  return Number(base + offset);
}

async function provisionD1Mailbox({ username, displayName, passwordHash = 'external-auth' }) {
  const mailbox = buildMailboxAddress(username);
  if (!mailbox) {
    throw new Error('Invalid or reserved mailbox username');
  }

  const createdAt = Date.now();
  const name = String(displayName || username).trim() || username;

  // Проверяем состояние во всех трёх таблицах, чтобы чинить partial state
  const [existingMailbox] = await queryD1(
    'SELECT id FROM mailboxes WHERE LOWER(address) = LOWER(?) LIMIT 1',
    [mailbox]
  );
  const [existingAddress] = await queryD1(
    'SELECT id, mailbox_id FROM addresses WHERE LOWER(address) = LOWER(?) LIMIT 1',
    [mailbox]
  );
  const [existingUser] = await queryD1(
    'SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
    [mailbox]
  );

  if (existingMailbox && existingAddress && existingUser) {
    return {
      mailbox,
      alreadyExists: true,
      userId: existingUser.id,
      mailboxId: existingMailbox.id,
      addressId: existingAddress.id
    };
  }

  const mailboxId = existingMailbox?.id ?? generateNumericId();
  const addressId = existingAddress?.id ?? generateNumericId();
  const userId    = existingUser?.id    ?? generateNumericId();

  // 1. mailboxes — главная сущность
  if (!existingMailbox) {
    await queryD1(
      `INSERT INTO mailboxes (id, domain_id, address, display_name, kind, signature, auto_reply, forward_to, state, created_at)
       VALUES (?, ?, ?, ?, 'personal', '', NULL, '[]', 8, ?)`,
      [mailboxId, D1_DOMAIN_ID, mailbox, name, createdAt]
    );
  }

  // 2. addresses — ссылается на mailboxes.id
  if (!existingAddress) {
    await queryD1(
      `INSERT INTO addresses (id, address, domain_id, mailbox_id, is_primary, display_name, created_at)
       VALUES (?, ?, ?, ?, 1, NULL, ?)`,
      [addressId, mailbox, D1_DOMAIN_ID, mailboxId, createdAt]
    );
  }

  // 3. users
  if (!existingUser) {
    await queryD1(
      `INSERT INTO users (id, email, name, password_hash, role, status, must_change_password, totp_enabled, preferences, created_at, totp_last_step)
       VALUES (?, ?, ?, ?, 'member', 'active', 0, 0, '{}', ?, 0)`,
      [userId, mailbox, name, passwordHash, createdAt]
    );
  }

  // 4. mailbox_members — идемпотентно
  await queryD1(
    `INSERT INTO mailbox_members (mailbox_id, user_id, can_send)
     SELECT ?, ?, 1
     WHERE NOT EXISTS (
       SELECT 1 FROM mailbox_members WHERE mailbox_id = ? AND user_id = ?
     )`,
    [mailboxId, userId, mailboxId, userId]
  );

  return { mailbox, userId, mailboxId, addressId, alreadyExists: false };
}

module.exports = {
  sendMail,
  sendRegistrationConfirm,
  sendPasswordReset,
  buildMailboxAddress,
  MAIL_DOMAIN,
  FROM,
  provisionD1Mailbox,
  queryD1
};
