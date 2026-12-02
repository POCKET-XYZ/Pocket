import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from './notifications.service';
import { escapeHtml, render, type NotificationEvent } from './templates';

const paid: NotificationEvent = {
  type: 'milestone_paid',
  contractId: 'contract-1',
  milestoneTitle: 'Lead list',
  amount: '100.5',
};

type PrismaMock = {
  verificationRequest: { findMany: jest.Mock };
  user: { findMany: jest.Mock };
};

function serviceWith(values: Record<string, string>, prisma: PrismaMock) {
  const config = { get: (key: string) => values[key] } as unknown as ConfigService;
  return new NotificationsService(prisma as unknown as PrismaService, config);
}

const ON = {
  'email.resendApiKey': 're_test_key',
  'email.from': 'Pocket <hola@example.com>',
  'email.webPublicUrl': 'https://pocket.example',
};

describe('NotificationsService', () => {
  let fetchMock: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;
  let prisma: PrismaMock;

  beforeEach(() => {
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('{"id":"email-1"}', { status: 200 }));
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    prisma = {
      verificationRequest: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { userId: 'specialist-1', contactEmail: 'ana@example.com' },
          ]),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
  });

  afterEach(() => jest.restoreAllMocks());

  it("sends Resend the email, to the user's verified contact email", async () => {
    await serviceWith(ON, prisma).sendToUsers(['specialist-1'], paid);

    expect(prisma.verificationRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: { in: ['specialist-1'] },
          status: { in: ['approved', 'pending'] },
        },
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      authorization: 'Bearer re_test_key',
      'content-type': 'application/json',
    });
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      from: 'Pocket <hola@example.com>',
      to: ['ana@example.com'],
      subject: 'Te pagaron 100.5 USDC',
      html: expect.stringContaining('https://pocket.example/contracts/contract-1'),
      text: expect.stringContaining('https://pocket.example/contracts/contract-1'),
    });
  });

  it('logs the id Resend gives the email, never the address', async () => {
    await serviceWith(ON, prisma).sendToUsers(['specialist-1'], paid);
    expect(log).toHaveBeenCalledWith(
      'Email milestone_paid to user specialist-1 accepted by Resend: email-1',
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('ana@example.com');
  });

  it('uses the contact email over the sign-in one, without looking the other up', async () => {
    await serviceWith(ON, prisma).sendToUsers(['specialist-1'], paid);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('emails the address a user signed in with when they sent no details yet', async () => {
    prisma.verificationRequest.findMany.mockResolvedValue([
      { userId: 'startup-1', contactEmail: 'empresa@example.com' },
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'specialist-2', email: 'luis@gmail.com' },
    ]);
    await serviceWith(ON, prisma).sendToUsers(['startup-1', 'specialist-2'], paid);

    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['specialist-2'] }, email: { not: null }, deletedAt: null },
      select: { id: true, email: true },
    });
    const recipients = fetchMock.mock.calls.map(
      ([, init]) => (JSON.parse((init as RequestInit).body as string) as { to: string[] }).to[0],
    );
    expect(recipients.sort()).toEqual(['empresa@example.com', 'luis@gmail.com']);
  });

  it('sends nothing to a user with no email at all, and says so in the logs', async () => {
    prisma.verificationRequest.findMany.mockResolvedValue([]);
    await serviceWith(ON, prisma).sendToUsers(['startup-1'], paid);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      'Email milestone_paid to user startup-1 not sent: no email on file',
    );
  });

  it('sends nothing at all without an API key', async () => {
    const service = serviceWith({ ...ON, 'email.resendApiKey': '' }, prisma);
    await service.sendToUsers(['specialist-1'], paid);
    await service.send('ana@example.com', { type: 'verification_approved' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.verificationRequest.findMany).not.toHaveBeenCalled();
  });

  it('never throws when Resend is down, and logs without the address', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      serviceWith(ON, prisma).sendToUsers(['specialist-1'], paid),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('milestone_paid'));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@example.com');
  });

  it('never throws when Resend refuses the email', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"message":"bad ana@example.com"}', { status: 422 }),
    );
    await expect(
      serviceWith(ON, prisma).send('ana@example.com', { type: 'verification_approved' }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 422'));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ana@example.com');
  });

  it('never throws when the database lookup fails', async () => {
    prisma.verificationRequest.findMany.mockRejectedValue(new Error('connection lost'));
    await expect(
      serviceWith(ON, prisma).sendToUsers(['specialist-1'], paid),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns at once from notify, without waiting for or failing on the send', () => {
    fetchMock.mockRejectedValue(new Error('down'));
    const service = serviceWith(ON, prisma);
    expect(service.notifyUsers(['specialist-1'], paid)).toBeUndefined();
    expect(
      service.notifyEmail('ana@example.com', { type: 'verification_approved' }),
    ).toBeUndefined();
  });
});

describe('templates', () => {
  it('escapes what users typed in the HTML and keeps it readable in the text', () => {
    const email = render(
      {
        type: 'changes_requested',
        contractId: 'c-1',
        milestoneTitle: 'Hito 1',
        feedback: '<script>alert("x")</script> & more',
      },
      'https://pocket.example/',
    );
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more',
    );
    expect(email.text).toContain('<script>alert("x")</script> & more');
    expect(email.html).toContain('href="https://pocket.example/contracts/c-1"');
  });

  it('keeps a subject on one line whatever the title holds', () => {
    const email = render(
      { type: 'hired', contractId: 'c-1', jobTitle: 'Growth\nplan' },
      'https://pocket.example',
    );
    expect(email.subject).toBe('Te contrataron para "Growth plan"');
  });

  it('tells the specialist when the price paid is not the one they asked', () => {
    const email = render(
      {
        type: 'hired',
        contractId: 'c-1',
        jobTitle: 'Growth plan',
        counteroffer: { offered: '105', asked: '175' },
      },
      'https://pocket.example',
    );
    expect(email.text).toContain('por 105 USDC. Tú pediste 175 USDC.');
  });

  it('tells a hired specialist there is nothing to accept, and that they can turn it down', () => {
    const email = render(
      { type: 'hired', contractId: 'c-1', jobTitle: 'Growth plan' },
      'https://pocket.example',
    );
    expect(email.text).toContain('No tienes que aceptar nada');
    expect(email.text).toContain('puedes rechazar el contrato antes del depósito');
    expect(email.html).toContain('href="https://pocket.example/contracts/c-1"');
  });

  it('asks a hired specialist to open the contract when the escrow waits for their wallet', () => {
    const waiting = render(
      { type: 'hired', contractId: 'c-1', jobTitle: 'Growth plan', escrowPending: true },
      'https://pocket.example',
    );
    const ready = render(
      { type: 'hired', contractId: 'c-1', jobTitle: 'Growth plan' },
      'https://pocket.example',
    );
    expect(waiting.text).toContain('Abre el contrato en Pocket');
    expect(ready.text).not.toContain('Abre el contrato en Pocket');
  });

  it('asks a funded specialist to verify who they are, only when they still have to', () => {
    const pending = render(
      { type: 'escrow_funded', contractId: 'c-1', identityPending: true },
      'https://pocket.example',
    );
    const done = render({ type: 'escrow_funded', contractId: 'c-1' }, 'https://pocket.example');
    expect(pending.text).toContain('Antes de tu primera entrega, verifica tu identidad');
    expect(done.text).not.toContain('verifica tu identidad');
  });

  it('escapes every HTML special character', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });
});
