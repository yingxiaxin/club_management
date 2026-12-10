/**
 * SMTP 发信（点名表等）。凭据仅来自环境变量，勿入库。
 */
import nodemailer from 'nodemailer'

function err(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

export function getSmtpConfig() {
  const host = String(process.env.SMTP_HOST || '').trim()
  const port = Number(process.env.SMTP_PORT || 465)
  const user = String(process.env.SMTP_USER || '').trim()
  const pass = String(process.env.SMTP_PASS || '').trim()
  const from = String(process.env.SMTP_FROM || user).trim()
  const secure =
    process.env.SMTP_SECURE === '0' || process.env.SMTP_SECURE === 'false'
      ? false
      : port === 465
  return { host, port, user, pass, from, secure }
}

export function isSmtpConfigured() {
  const c = getSmtpConfig()
  return Boolean(c.host && c.user && c.pass && c.from)
}

export function smtpStatusPublic() {
  const c = getSmtpConfig()
  const configured = isSmtpConfigured()
  return {
    configured,
    host: configured ? c.host : '',
    port: configured ? c.port : null,
    from: configured ? c.from : '',
    userMasked: configured ? maskEmail(c.user) : '',
  }
}

function maskEmail(email) {
  const s = String(email || '')
  const at = s.indexOf('@')
  if (at <= 1) return '***'
  return `${s[0]}***${s.slice(at)}`
}

/**
 * @param {{ to: string[], subject: string, text: string, attachments?: { filename: string, content: string|Buffer, contentType?: string }[] }} opts
 */
export async function sendMail(opts) {
  if (!isSmtpConfigured()) {
    throw err('服务器未配置 SMTP（请在 .env 填写 SMTP_HOST/USER/PASS 等）', 503)
  }
  const to = [...new Set((opts.to || []).map((x) => String(x || '').trim()).filter(Boolean))]
  if (!to.length) throw err('收件人为空', 400)
  const c = getSmtpConfig()
  const transporter = nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: { user: c.user, pass: c.pass },
  })
  const info = await transporter.sendMail({
    from: c.from,
    to: to.join(', '),
    subject: String(opts.subject || '').trim() || '（无主题）',
    text: String(opts.text || ''),
    attachments: opts.attachments || [],
  })
  return {
    messageId: info.messageId || '',
    accepted: info.accepted || [],
    rejected: info.rejected || [],
  }
}
