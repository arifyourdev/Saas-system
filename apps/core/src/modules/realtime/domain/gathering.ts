interface Waiting<Question, Answer> {
  question: Question;
  resolve: (answer: Answer) => void;
  reject: (reason: unknown) => void;
}

/**
 * Answers questions that arrive together with one query. The first goes out at once, and those that come while
 * it runs share the next. After a restart a thousand browsers connect within seconds, and asking for each of
 * them separately would keep the database busy for longer than they are willing to wait.
 */
export class Gathering<Question, Answer> {
  /** For each key with a running query, what came in since it began. */
  readonly #waiting = new Map<string, Waiting<Question, Answer>[]>();

  /** `answer` returns one answer for each question, in the same order. */
  constructor(private readonly answer: (key: string, questions: Question[]) => Promise<readonly Answer[]>) {}

  /** Only questions with the same key can share a query. */
  ask(key: string, question: Question): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const next = { question, resolve, reject };
      const waiting = this.#waiting.get(key);
      if (waiting) waiting.push(next);
      else void this.run(key, next);
    });
  }

  private async run(key: string, first: Waiting<Question, Answer>): Promise<void> {
    const waiting: Waiting<Question, Answer>[] = [];
    this.#waiting.set(key, waiting);
    for (let batch = [first]; batch.length > 0; batch = waiting.splice(0)) {
      try {
        const answers = await this.answer(
          key,
          batch.map(({ question }) => question),
        );
        if (answers.length !== batch.length) throw new Error('expected one answer for each question');
        answers.forEach((answer, index) => batch[index]?.resolve(answer));
      } catch (err) {
        batch.forEach(({ reject }) => {
          reject(err);
        });
      }
    }
    this.#waiting.delete(key);
  }
}
