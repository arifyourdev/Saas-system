import { createTransport, type Transporter } from 'nodemailer';

export interface Email {
  to: string;
  subject: string;
  text: string;
  /** Becomes the Message-ID, so mail systems can recognise a repeated delivery. */
  id: string;
}

/** Sends over SMTP: Mailpit on a developer's computer, Amazon SES in production. */
export class Mailer {
  readonly #transport: Transporter;
  readonly #from: string;

  constructor(options: { url: string; from: string }) {
    this.#transport = createTransport({
      url: options.url,
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 15_000,
    });
    this.#from = options.from;
  }

  async send({ to, subject, text, id }: Email): Promise<void> {
    const domain = this.#from.replace(/^.*@/, '').replace(/>.*$/, '');
    // An object, not a string, so an address can never be read as two.
    await this.#transport.sendMail({
      from: this.#from,
      to: { name: '', address: to },
      subject,
      text,
      messageId: `<${id}@${domain}>`,
    });
  }
}
