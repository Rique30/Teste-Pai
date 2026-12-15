// Envio de e-mail pelo Resend (https://resend.com), usado pelo backup semanal (api/backup.js).
// Variáveis na Vercel:
//   RESEND_API_KEY  chave da API do Resend (obrigatória)
//   BACKUP_EMAIL    para quem vai o backup; vários e-mails separados por vírgula (obrigatória)
//   BACKUP_FROM     remetente (opcional). Sem ela usa o remetente de teste do Resend, que só entrega
//                   no e-mail da própria conta do Resend.
export const faltaConfig = () => ["RESEND_API_KEY", "BACKUP_EMAIL"].filter(k => !process.env[k]);

export async function enviarEmail({ assunto, html, anexos = [] }) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: process.env.BACKUP_FROM || "Backup <onboarding@resend.dev>",
      to: process.env.BACKUP_EMAIL.split(",").map(s => s.trim()).filter(Boolean),
      subject: assunto,
      html,
      attachments: anexos.map(a => ({ filename: a.nome, content: Buffer.from(a.texto, "utf8").toString("base64") }))
    })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `O Resend respondeu ${r.status}.`);
  return j.id;
}

// planilha CSV que abre direto no Excel em português: separador ";" e acentos certos (BOM)
export function csv(cabecalho, linhas) {
  const cel = v => { const s = v == null ? "" : String(v); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return "﻿" + [cabecalho, ...linhas].map(l => l.map(cel).join(";")).join("\r\n");
}

// a Vercel chama o agendamento com "Authorization: Bearer <CRON_SECRET>"; sem esse segredo ninguém dispara o backup
export const autorizado = req => !!process.env.CRON_SECRET && req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`;

export const dataHoraBR = d => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
