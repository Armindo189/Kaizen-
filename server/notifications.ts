import nodemailer from 'nodemailer';

export function isEmailProviderConfigured(): boolean {
  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) return true;
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return true;
  return false;
}

export function isSmsProviderConfigured(): boolean {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    process.env.TWILIO_FROM_NUMBER &&
    process.env.ADMIN_SMS_TO
  );
}

export async function sendOtpEmail(toEmail: string, otpCode: string, purpose: 'register' | 'login' | 'recover'): Promise<{
  sent: boolean;
  provider: 'resend' | 'smtp' | 'none';
  error?: string;
}> {
  const actionLabel = purpose === 'register'
    ? 'Confirmação de criação de conta'
    : (purpose === 'recover' ? 'Recuperação de acesso' : 'Código de entrada');

  const subject = `[Deriv Pro Bot] ${actionLabel}: ${otpCode}`;
  const html = `
    <div style="font-family:Segoe UI,Arial,sans-serif;background:#070b0d;color:#e8fff6;padding:24px;border-radius:12px;max-width:480px;margin:auto;border:1px solid #1b2b2f">
      <h2 style="margin:0 0 12px;color:#00f5a0">DERIV PRO BOT</h2>
      <p style="font-size:14px;line-height:1.5;color:#cfe8df">${actionLabel}. Utilize o código OTP abaixo para confirmar o seu endereço de e-mail:</p>
      <div style="font-size:28px;font-weight:900;letter-spacing:6px;background:#0d1316;border:1px solid #00f5a0;padding:14px 20px;border-radius:10px;text-align:center;color:#00f5a0;margin:18px 0">${otpCode}</div>
      <p style="font-size:12px;color:#78908a">Este código expira em 10 minutos. Se não solicitou este acesso, ignore este e-mail.</p>
    </div>
  `;

  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.RESEND_API_KEY.trim()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: process.env.SMTP_FROM || 'Deriv Pro Bot <onboarding@resend.dev>',
          to: [toEmail],
          subject,
          html
        })
      });
      if (!res.ok) {
        const body = await res.text();
        return { sent: false, provider: 'resend', error: `Resend HTTP ${res.status}: ${body.slice(0, 140)}` };
      }
      return { sent: true, provider: 'resend' };
    } catch (err: any) {
      return { sent: false, provider: 'resend', error: err.message || String(err) };
    }
  }

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: String(process.env.SMTP_SECURE || 'false') === 'true',
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS
        }
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: toEmail,
        subject,
        html
      });
      return { sent: true, provider: 'smtp' };
    } catch (err: any) {
      return { sent: false, provider: 'smtp', error: err.message || String(err) };
    }
  }

  return { sent: false, provider: 'none' };
}

export async function sendAdminSmsNotification(payload: {
  userName: string;
  userEmail: string;
  requestType: string;
  message: string;
}): Promise<{
  sent: boolean;
  status: 'sent' | 'not_configured' | 'failed';
  info: string;
}> {
  if (!isSmsProviderConfigured()) {
    return {
      sent: false,
      status: 'not_configured',
      info: 'Fornecedor externo de SMS (Twilio) ainda não configurado nas variáveis de ambiente.'
    };
  }

  const sid = process.env.TWILIO_ACCOUNT_SID!;
  const token = process.env.TWILIO_AUTH_TOKEN!;
  const from = process.env.TWILIO_FROM_NUMBER!;
  const to = process.env.ADMIN_SMS_TO!;

  const bodyText = `[Deriv Pro Bot] ${payload.requestType} de ${payload.userName || payload.userEmail}: ${payload.message.slice(0, 220)}`;
  const form = new URLSearchParams({ From: from, To: to, Body: bodyText });

  try {
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: form.toString()
    });
    const text = await res.text();
    if (!res.ok) {
      return {
        sent: false,
        status: 'failed',
        info: `Falha no envio externo de SMS (Twilio HTTP ${res.status}). Pedido guardado na caixa interna.`
      };
    }
    const parsed = JSON.parse(text);
    return {
      sent: true,
      status: 'sent',
      info: `SMS enviado ao administrador (SID: ${parsed.sid || 'OK'}).`
    };
  } catch (err: any) {
    return {
      sent: false,
      status: 'failed',
      info: `Erro de rede ao contactar fornecedor SMS: ${err.message || String(err)}`
    };
  }
}
