import { z } from 'zod'

const MAX_PUBLIC_FIELDS = 64
const publicValue = z.string().max(4_000)

export const publicValuesSchema = z
  .record(z.string().min(1).max(100), publicValue)
  .refine((value) => Object.keys(value).length <= MAX_PUBLIC_FIELDS, 'too many fields')

