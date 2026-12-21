/**
 * What the news job spends on OpenAI, counted from the token counts OpenAI returns (ADO-662).
 *
 * meterOpenAI() wraps the client, so every call is counted, whatever the caller does with the answer.
 * The amounts are kept in memory and saved to `budgets` in batches (save), because one database write
 * per call would slow a job that has 4 minutes. A failed save is not tried again: the database may have
 * booked it and only the answer got lost, and a second try would count it twice. It is reported instead
 * (failed), and still counts toward the cap in this run.
 *
 *   const spend = new OpenAISpend({ limitUsd: 5 });
 *   const openai = meterOpenAI(new OpenAI(), spend);
 *   await spend.openDay(supabase);   // what was spent earlier today
 *   if (!spend.atLimit()) await openai.embeddings.create(...);
 *   await spend.save(supabase);
 */

// USD per 1M tokens, checked December 21, 2026: https://developers.openai.com/api/docs/models
// A model missing here is reported as unpriced, never counted as free.
const PRICES = {
  'gpt-4o-mini': { input: 0.15, cachedInput: 0.075, output: 0.60 },
  'text-embedding-ada-002': { input: 0.10, cachedInput: 0.10, output: 0 },
};

/** The cost of one answer in USD, or null when it cannot be worked out. */
export function costUsd(model, usage) {
  const price = PRICES[model];
  if (!price || !Number.isFinite(usage?.prompt_tokens)) return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const output = usage.completion_tokens ?? 0;
  return ((usage.prompt_tokens - cached) * price.input + cached * price.cachedInput + output * price.output) / 1e6;
}

/** OpenAI's usage page and the `budgets` table both count by UTC day. */
const utcDay = () => new Date().toISOString().slice(0, 10);

export class OpenAISpend {
  constructor({ limitUsd, today = utcDay }) {
    this.limitUsd = limitUsd;
    this.today = today;
    this.day = today();
    this.savedUsd = 0;        // today's total in the database, as far as this run knows
    this.unsaved = new Map(); // day -> { usd, calls }
    this.run = { usd: 0, calls: 0, unpriced: 0 };
    this.failed = { usd: 0, calls: 0, error: null }; // batches that may be missing from the database
  }

  /** Counts one answered call. */
  record(model, usage) {
    const usd = costUsd(model, usage);
    if (usd === null) this.run.unpriced++;
    this.startNewDay();
    const waiting = this.unsaved.get(this.day) ?? { usd: 0, calls: 0 };
    this.unsaved.set(this.day, { usd: waiting.usd + (usd ?? 0), calls: waiting.calls + 1 });
    this.run.usd += usd ?? 0;
    this.run.calls++;
  }

  get spentTodayUsd() {
    this.startNewDay();
    return this.savedUsd + (this.unsaved.get(this.day)?.usd ?? 0);
  }

  atLimit() {
    return this.spentTodayUsd >= this.limitUsd;
  }

  get unsavedCalls() {
    return [...this.unsaved.values()].reduce((sum, { calls }) => sum + calls, 0);
  }

  /**
   * Reads what was already spent today. Makes the day's row first, with the real cap in it: the admin
   * page shows cap_usd, and increment_budget would create the row with $50.
   * Returns an error message, or null.
   */
  async openDay(supabase) {
    this.startNewDay();
    try {
      const { data, error } = await supabase.from('budgets')
        .upsert({ day: this.day, cap_usd: this.limitUsd }, { onConflict: 'day' }).select('spent_usd').single();
      if (error) return error.message;
      this.savedUsd = Number(data.spent_usd ?? 0);
      return null;
    } catch (err) {
      return err.message;
    }
  }

  /** Adds the unsaved amounts to `budgets`. Never throws: what may be missing is added to `failed`. */
  async save(supabase) {
    const batches = [...this.unsaved];
    this.unsaved.clear();
    for (const [day, { usd, calls }] of batches) {
      if (day === this.day) this.savedUsd += usd;
      try {
        const { error } = await supabase.rpc('increment_budget', { p_day: day, p_cost: usd, p_calls: calls });
        if (error) throw new Error(error.message);
      } catch (err) {
        this.failed = { usd: this.failed.usd + usd, calls: this.failed.calls + calls, error: err.message };
      }
    }
  }

  // A run can cross midnight UTC: the new day starts at zero.
  startNewDay() {
    const day = this.today();
    if (day === this.day) return;
    this.day = day;
    this.savedUsd = 0;
  }
}

/** The two OpenAI calls the news job makes, each counted in `spend`. */
export function meterOpenAI(openai, spend) {
  const counted = (call) => async (params, options) => {
    const answer = await call(params, options);
    spend.record(params.model, answer?.usage);
    return answer;
  };
  return {
    embeddings: { create: counted((...args) => openai.embeddings.create(...args)) },
    chat: { completions: { create: counted((...args) => openai.chat.completions.create(...args)) } },
  };
}
