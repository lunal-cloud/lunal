import { isClerkAPIResponseError } from '@clerk/react/errors'
import { apiErrorMessage } from '@/lib/apiError'

/** What went wrong with an account change, to show: Clerk's errors, core's, or a plain one thrown here. */
export const accountErrorMessage = (error: unknown) =>
  isClerkAPIResponseError(error)
    ? (error.errors[0]?.longMessage ?? error.errors[0]?.message ?? 'Something went wrong.')
    : apiErrorMessage(error, error instanceof Error && !('response' in error) ? error.message : undefined)
