import { InMemoryAccountStore } from '../testing/in-memory-account-store';
import { ProgramQueries } from './program-queries';

describe('ProgramQueries.programs', () => {
  it('pages through every program, newest first, with no gaps', async () => {
    const store = new InMemoryAccountStore();
    for (let index = 1; index <= 5; index++) {
      store.addProgram({
        id: `00000000-0000-4000-8000-00000000000${index}`,
        name: `Program ${index}`,
        createdAt: new Date(`2026-11-26T10:0${index}:00.000Z`),
      });
    }
    const queries = new ProgramQueries(store);

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await queries.programs({ limit: 2, cursor });
      seen.push(...page.programs.map((program) => program.name));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(seen).toEqual([
      'Program 5',
      'Program 4',
      'Program 3',
      'Program 2',
      'Program 1',
    ]);
  });

  it('answers an empty page when there are no programs', async () => {
    const queries = new ProgramQueries(new InMemoryAccountStore());
    expect(await queries.programs({ limit: 50 })).toEqual({
      programs: [],
      nextCursor: null,
    });
  });
});
