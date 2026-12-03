import { ApiError } from "../api";

const NEXT_STEP: Record<number, string> = {
  502: "The model had a problem. Try again, or pick another model.",
  503: "Stored results can still be explored.",
};

export interface Problem {
  message: string;
  next?: string;
}

const UNREACHABLE: Problem = {
  message: "The app cannot reach the backend.",
  next: "Start the backend on 127.0.0.1:8000, then reload this page.",
};

export function describeError(error: unknown): Problem {
  // The dev proxy answers "Bad Gateway" with no detail when the backend is down; the backend's own 502s carry one.
  if (error instanceof ApiError && error.status === 502 && error.message === "Bad Gateway") {
    return UNREACHABLE;
  }
  if (error instanceof ApiError) {
    return { message: error.message, next: NEXT_STEP[error.status] };
  }
  return UNREACHABLE;
}
