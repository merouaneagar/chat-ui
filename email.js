// ============================================================
// Email Service — nodemailer
// ============================================================
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

const AUTH_CONFIG_PATH = path.join(__dirname, '.auth.json');

function getAuthConfig() {
  try {
    if (fs.existsSync(AUTH_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(AUTH_CONFIG_PATH, 'utf-8'));
    }
  } catch (e) { /* ignore */ }
  return {};
}

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;

  const authConfig = getAuthConfig();
  
  if (!authConfig.smtp_host || !authConfig.smtp_user || !authConfig.smtp_pass) {
    console.warn('⚠️  Email non configuré (smtp manquant dans .auth.json)');
    return null;
  }

  transporter = nodemailer.createTransport({
    host: authConfig.smtp_host,
    port: authConfig.smtp_port || 587,
    secure: authConfig.smtp_port === 465,
    auth: {
      user: authConfig.smtp_user,
      pass: authConfig.smtp_pass,
    },
  });

  return transporter;
}

function getFromAddress() {
  const authConfig = getAuthConfig();
  return authConfig.smtp_from || authConfig.smtp_user || 'noreply@chatui.local';
}

async function sendInvitationEmail(toEmail, inviteLink, invitedByName) {
  const transport = getTransporter();
  if (!transport) {
    console.log(`[EMAIL] Pas de transport — lien d'invitation pour ${toEmail} : ${inviteLink}`);
    return { sent: false, link: inviteLink, reason: 'SMTP non configuré' };
  }

  const fromName = invitedByName || 'Chat UI';
  const fromAddr = getFromAddress();

  const html = `
    <div style="background:#171717;color:#ececec;font-family:sans-serif;padding:40px;max-width:560px;margin:0 auto;border-radius:16px">
      <div style="text-align:center;font-size:36px;margin-bottom:8px">✨</div>
      <h1 style="text-align:center;font-size:22px;margin:0 0 8px;color:#b388ff">Invitation à rejoindre Chat UI</h1>
      <p style="text-align:center;color:#b4b4b4;margin-bottom:28px">${fromName} t'invite à utiliser l'interface de chat intelligente</p>

      <div style="background:#2f2f2f;border-radius:12px;padding:20px;margin-bottom:24px">
        <p style="margin:0 0 12px;font-size:14px;color:#ececec">Pour accepter l'invitation :</p>
        <ol style="margin:0;padding-left:20px;color:#b4b4b4;font-size:14px;line-height:1.8">
          <li>Clique sur le bouton ci-dessous</li>
          <li>Connecte-toi avec ton compte Google</li>
          <li>C'est tout ! 🎉</li>
        </ol>
      </div>

      <a href="${inviteLink}" style="display:block;text-align:center;background:#b388ff;color:#1a1a2e;text-decoration:none;padding:14px 28px;border-radius:10px;font-size:16px;font-weight:600;margin-bottom:24px">
        Accepter l'invitation →
      </a>

      <div style="background:#2f2f2f;border-radius:8px;padding:12px;margin-bottom:24px">
        <p style="margin:0;font-size:12px;color:#6b6b6b">Lien direct :</p>
        <p style="margin:4px 0 0;font-size:12px;color:#b388ff;word-break:break-all">${inviteLink}</p>
      </div>

      <p style="text-align:center;font-size:12px;color:#6b6b6b">Ce lien expire dans 7 jours.</p>
    </div>
  `;

  try {
    const info = await transport.sendMail({
      from: `"${fromName}" <${fromAddr}>`,
      to: toEmail,
      subject: `✨ ${fromName} t'invite à rejoindre Chat UI`,
      html,
    });
    console.log(`[EMAIL] Invitation envoyée à ${toEmail} : ${info.messageId}`);
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error(`[EMAIL] Erreur envoi à ${toEmail}:`, err.message);
    return { sent: false, error: err.message, link: inviteLink };
  }
}

module.exports = { sendInvitationEmail };
