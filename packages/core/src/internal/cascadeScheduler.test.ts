import { activateCascade, joinCascade, notifyAfterCascade, ScheduledDerivation, settleCascadeDerivations } from './cascadeScheduler';

describe('cascadeScheduler', () => {
  it('runs deferred tasks in insertion order after queue promotion', async () => {
    const events: string[] = [];

    function first(): void {
      events.push('first');
    }

    function second(): void {
      events.push('second');
    }

    activateCascade();
    joinCascade(first);
    joinCascade(second);
    await Promise.resolve();

    expect(events).toEqual(['first', 'second']);
  });

  it('runs deferred tasks enqueued while flushing in insertion order', async () => {
    const events: string[] = [];

    function first(): void {
      events.push('first');
    }

    function second(): void {
      events.push('second');
      joinCascade(first);
    }

    activateCascade();
    joinCascade(first);
    joinCascade(second);
    await Promise.resolve();

    expect(events).toEqual(['first', 'second', 'first']);
  });

  it('runs a task enqueued by the single deferred task', async () => {
    const events: string[] = [];

    function first(): void {
      events.push('first');
      joinCascade(second);
    }

    function second(): void {
      events.push('second');
    }

    activateCascade();
    joinCascade(first);
    await Promise.resolve();

    expect(events).toEqual(['first', 'second']);
  });

  it('moves a pending derivation behind the wave that invalidated it', () => {
    const events: string[] = [];
    const second = new ScheduledDerivation(() => events.push('second'));
    const first = new ScheduledDerivation(() => {
      events.push('first');
      second.schedule();
    });
    const third = new ScheduledDerivation(() => events.push('third'));

    first.schedule();
    second.schedule();
    third.schedule();
    settleCascadeDerivations();

    expect(events).toEqual(['first', 'third', 'second']);
  });

  it('appends a canceled task after its peers when scheduled again', () => {
    const events: string[] = [];
    const first = new ScheduledDerivation(() => events.push('first'));
    const second = new ScheduledDerivation(() => events.push('second'));

    first.schedule();
    second.schedule();
    first.cancel();
    first.schedule();
    first.schedule();
    settleCascadeDerivations();

    expect(events).toEqual(['second', 'first']);
  });

  it('keeps deeper work pending when a nested drain fails', () => {
    const events: string[] = [];
    const deep = new ScheduledDerivation(() => events.push('deep'));
    const sibling = new ScheduledDerivation(() => events.push('sibling'));
    const failed = new ScheduledDerivation(() => {
      deep.schedule();
      throw new Error('nested failure');
    });
    const outer = new ScheduledDerivation(() => {
      failed.schedule();
      sibling.schedule();
      expect(() => notifyAfterCascade(() => undefined, undefined)).toThrow('nested failure');

      deep.schedule();
      sibling.schedule();
    });

    outer.schedule();
    settleCascadeDerivations();

    expect(events).toEqual(['sibling', 'deep']);
  });

  it('can reschedule discarded work after a top-level wave throws', () => {
    const error = new Error('failed derivation');
    const deeper = new ScheduledDerivation(vi.fn());
    const first = new ScheduledDerivation(() => {
      deeper.schedule();
      throw error;
    });
    const run = vi.fn();
    const sibling = new ScheduledDerivation(run);

    first.schedule();
    sibling.schedule();
    expect(settleCascadeDerivations).toThrow(error);
    expect(run).not.toHaveBeenCalled();

    sibling.schedule();
    deeper.schedule();
    settleCascadeDerivations();
    expect(run).toHaveBeenCalledTimes(1);
    expect(deeper.run).toHaveBeenCalledTimes(1);
  });
});
