/**
 * A query with its values kept apart from its text.
 *
 * The database layer accepts only Sql objects, never strings, so user input
 * cannot be concatenated into a query by accident:
 *
 *   sql`SELECT id FROM users WHERE email = ${email}`
 */
export class Sql {
  constructor(
    private readonly strings: readonly string[],
    private readonly parts: readonly unknown[],
  ) {}

  compile(): { text: string; values: unknown[] } {
    const values: unknown[] = [];
    return { text: this.render(values), values };
  }

  private render(values: unknown[]): string {
    return this.strings.reduce((text, string, i) => {
      const part = this.parts[i - 1];
      if (part instanceof Sql) return text + part.render(values) + string;
      values.push(part);
      return `${text}$${values.length}${string}`;
    });
  }
}

export function sql(strings: TemplateStringsArray, ...parts: unknown[]): Sql {
  return new Sql(strings, parts);
}
