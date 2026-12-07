export interface ParseResult {
  success: boolean;
  data: unknown;
}

export const createOrderSchema = {
  safeParse(value: unknown): ParseResult {
    return { success: true, data: value };
  },
};
