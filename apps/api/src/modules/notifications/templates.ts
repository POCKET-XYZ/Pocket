/**
 * Every email Pocket sends, in one place. Each is short and plain, with one
 * button to the page where the user acts. Anything a user typed (titles,
 * reasons, feedback) is escaped before it goes into the HTML.
 */

export type NotificationEvent =
  /** identityChecked: Didit verified the person; otherwise only their details were sent. */
  | { type: 'verification_approved'; identityChecked?: boolean }
  | { type: 'application_received'; jobId: string; jobTitle: string }
  | { type: 'application_not_selected'; jobTitle: string }
  | {
      type: 'hired';
      contractId: string;
      jobTitle: string;
      /** The startup pays a price other than the one the specialist asked. */
      counteroffer?: { offered: string; asked: string };
      /** The escrow waits for the specialist to open the contract (their wallet). */
      escrowPending?: boolean;
    }
  | { type: 'offer_declined'; contractId: string; jobTitle: string }
  | { type: 'offer_withdrawn'; jobTitle: string }
  | { type: 'offer_updated'; contractId: string; jobTitle: string }
  | { type: 'terms_accepted'; contractId: string; jobTitle: string }
  /** identityPending: the specialist still has to verify who they are before delivering. */
  | { type: 'escrow_funded'; contractId: string; identityPending?: boolean }
  | { type: 'milestone_delivered'; contractId: string; milestoneTitle: string }
  | {
      type: 'changes_requested';
      contractId: string;
      milestoneTitle: string;
      feedback: string;
    }
  | { type: 'milestone_paid'; contractId: string; milestoneTitle: string; amount: string }
  | { type: 'dispute_opened'; disputeId: string; milestoneTitle: string }
  | {
      type: 'dispute_resolved';
      disputeId: string;
      milestoneTitle: string;
      specialistAmount: string;
      startupAmount: string;
    }
  | { type: 'report_ready'; contractId: string; jobTitle: string }
  | {
      type: 'chat_message';
      contractId: string;
      jobTitle: string;
      from: 'startup' | 'specialist' | 'manager';
    };

export type NotificationType = NotificationEvent['type'];

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** What one email says, before the layout wraps it. */
interface Content {
  subject: string;
  /** Plain-text paragraphs. Escaped for the HTML version. */
  paragraphs: string[];
  button: { label: string; path: string };
}

/** Who wrote, as a chat email names them. */
const CHAT_AUTHORS = {
  startup: 'La empresa',
  specialist: 'El experto',
  manager: 'Un manager de Pocket',
} as const;

function content(event: NotificationEvent): Content {
  switch (event.type) {
    case 'verification_approved':
      return event.identityChecked
        ? {
            subject: 'Tu identidad está verificada',
            paragraphs: [
              'Verificamos tu identidad. Ya puedes usar todo Pocket, y te avisaremos a este correo de cada novedad.',
            ],
            button: { label: 'Abrir Pocket', path: '/' },
          }
        : {
            subject: 'Tu cuenta de Pocket está activa',
            paragraphs: [
              'Ya completaste tus datos. Puedes usar Pocket, y te avisaremos a este correo de cada novedad.',
            ],
            button: { label: 'Abrir Pocket', path: '/' },
          };
    case 'application_received':
      return {
        subject: `Alguien se postuló a "${event.jobTitle}"`,
        paragraphs: [
          `Un experto se postuló a "${event.jobTitle}" con su propuesta y su precio. Revísala y, si te convence, contrátalo.`,
        ],
        button: { label: 'Ver postulantes', path: `/jobs/${event.jobId}/applicants` },
      };
    case 'application_not_selected':
      return {
        subject: `Tu postulación a "${event.jobTitle}"`,
        paragraphs: [
          `La empresa eligió a otra persona para "${event.jobTitle}". Gracias por postularte: hay más trabajos abiertos esperando tu propuesta.`,
        ],
        button: { label: 'Ver trabajos', path: '/jobs' },
      };
    case 'hired':
      return {
        subject: `Te contrataron para "${event.jobTitle}"`,
        paragraphs: [
          event.counteroffer
            ? `Una empresa te contrató para "${event.jobTitle}" por ${event.counteroffer.offered} USDC. Tú pediste ${event.counteroffer.asked} USDC.`
            : `Una empresa te contrató para "${event.jobTitle}".`,
          'No tienes que aceptar nada: en el contrato ves los hitos, los montos y las fechas. Empieza cuando la empresa deposite el pago; te avisamos cuando pase.',
          ...(event.escrowPending
            ? [
                'Abre el contrato en Pocket: así queda lista tu billetera para recibir los pagos y la empresa puede depositar.',
              ]
            : []),
          'Si no puedes hacerlo, puedes rechazar el contrato antes del depósito.',
        ],
        button: { label: 'Ver el contrato', path: `/contracts/${event.contractId}` },
      };
    case 'offer_declined':
      return {
        subject: `El experto rechazó el contrato de "${event.jobTitle}"`,
        paragraphs: [
          `El experto rechazó el contrato para "${event.jobTitle}". Tu trabajo sigue abierto: puedes elegir a otro postulante.`,
        ],
        button: {
          label: 'Elegir a otro postulante',
          path: `/contracts/${event.contractId}`,
        },
      };
    case 'offer_withdrawn':
      return {
        subject: `La empresa canceló tu contratación para "${event.jobTitle}"`,
        paragraphs: [
          `La empresa canceló tu contratación para "${event.jobTitle}" antes de depositar el pago. Tu postulación sigue en pie: si te vuelve a elegir, te avisamos.`,
        ],
        button: { label: 'Ver mis postulaciones', path: '/applications' },
      };
    case 'offer_updated':
      return {
        subject: `La empresa cambió tu contrato de "${event.jobTitle}"`,
        paragraphs: [
          `La empresa cambió tu contrato para "${event.jobTitle}": puede ser el precio, los hitos o las fechas. No tienes que aceptar nada; en el contrato ves qué cambió.`,
          'Si con los cambios ya no puedes hacerlo, puedes rechazar el contrato antes de que la empresa deposite el pago.',
        ],
        button: { label: 'Ver el contrato', path: `/contracts/${event.contractId}` },
      };
    case 'terms_accepted':
      return {
        subject: `El experto aceptó tus términos para "${event.jobTitle}"`,
        paragraphs: [
          `El experto aceptó tus términos para "${event.jobTitle}". Deposita el pago en el contrato para que empiece el trabajo.`,
        ],
        button: { label: 'Depositar el pago', path: `/contracts/${event.contractId}` },
      };
    case 'escrow_funded':
      return {
        subject: 'El pago está depositado: ya puedes empezar',
        paragraphs: [
          'La empresa depositó el pago en tu contrato. El dinero queda guardado en el contrato y se libera con cada hito aprobado: ya puedes empezar a trabajar.',
          ...(event.identityPending
            ? [
                'Antes de tu primera entrega, verifica tu identidad en Pocket con tu documento y una selfie. Toma unos minutos y se hace una sola vez.',
              ]
            : []),
        ],
        button: { label: 'Ver el contrato', path: `/contracts/${event.contractId}` },
      };
    case 'milestone_delivered':
      return {
        subject: `El experto entregó "${event.milestoneTitle}"`,
        paragraphs: [
          `El experto entregó "${event.milestoneTitle}". Revísalo y aprueba el pago o pide cambios.`,
        ],
        button: { label: 'Revisar la entrega', path: `/contracts/${event.contractId}` },
      };
    case 'changes_requested':
      return {
        subject: `Te pidieron cambios en "${event.milestoneTitle}"`,
        paragraphs: [
          `La empresa pidió cambios en "${event.milestoneTitle}":`,
          event.feedback,
        ],
        button: { label: 'Ver el contrato', path: `/contracts/${event.contractId}` },
      };
    case 'milestone_paid':
      return {
        subject: `Te pagaron ${event.amount} USDC`,
        paragraphs: [
          `La empresa aprobó "${event.milestoneTitle}" y se liberó el pago de ${event.amount} USDC a tu wallet.`,
        ],
        button: { label: 'Ver el contrato', path: `/contracts/${event.contractId}` },
      };
    case 'dispute_opened':
      return {
        subject: `Abrieron una disputa sobre "${event.milestoneTitle}"`,
        paragraphs: [
          `La otra parte abrió una disputa sobre "${event.milestoneTitle}". Los fondos del hito se quedan en el contrato hasta que un manager decida. Agrega tu evidencia.`,
        ],
        button: { label: 'Ver la disputa', path: `/disputes/${event.disputeId}` },
      };
    case 'dispute_resolved':
      return {
        subject: `Se resolvió la disputa sobre "${event.milestoneTitle}"`,
        paragraphs: [
          `Un manager resolvió la disputa sobre "${event.milestoneTitle}".`,
          `El experto recibe ${event.specialistAmount} USDC y la empresa recibe ${event.startupAmount} USDC.`,
        ],
        button: { label: 'Ver la decisión', path: `/disputes/${event.disputeId}` },
      };
    case 'chat_message':
      return {
        subject: `Te escribieron en el chat de "${event.jobTitle}"`,
        paragraphs: [
          `${CHAT_AUTHORS[event.from]} te escribió en el chat de "${event.jobTitle}".`,
        ],
        button: { label: 'Abrir el chat', path: `/contracts/${event.contractId}#chat` },
      };
    case 'report_ready':
      return {
        subject: `El reporte de "${event.jobTitle}" está listo`,
        paragraphs: [
          `El contrato "${event.jobTitle}" terminó. Su reporte ya está listo: cada meta contra su resultado, cada hito contra su fecha y cada pago comprobable en Stellar.`,
        ],
        button: {
          label: 'Ver el reporte',
          path: `/contracts/${event.contractId}/report`,
        },
      };
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A subject is one line: whatever a user typed cannot break it. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 150);
}

/** Wrap an email's content in the shared layout, as HTML and as plain text. */
export function render(event: NotificationEvent, webUrl: string): RenderedEmail {
  const { subject, paragraphs, button } = content(event);
  const link = `${webUrl.replace(/\/+$/, '')}${button.path}`;
  const body = paragraphs
    .map(
      (paragraph) =>
        `<p style="margin:0 0 16px;white-space:pre-line">${escapeHtml(paragraph)}</p>`,
    )
    .join('');
  const html = `<!doctype html>
<html lang="es"><body style="margin:0;padding:24px;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
<p style="margin:0 0 24px;font-weight:bold;font-size:18px">Pocket</p>
${body}
<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#1c1917;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px">${escapeHtml(button.label)}</a></p>
<p style="margin:0;font-size:12px;color:#78716c">Recibes este correo porque tienes una cuenta en Pocket.</p>
</div>
</body></html>`;
  const text = [...paragraphs, `${button.label}: ${link}`].join('\n\n');
  return { subject: oneLine(subject), html, text };
}
