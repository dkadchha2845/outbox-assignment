import { useSearchParams } from 'react-router';
import { GoogleButton } from '../components/auth/GoogleButton';
import { Logo } from '../components/layout/Logo';
import { loginErrorMessage } from '../lib/login-errors';

/**
 * The login screen: the Figma's centered card, under a header with the logo
 * that the Figma does not have.
 *
 * The Figma also draws Email and Password fields and a green Login button.
 * They are left out on purpose (docs/PRD.md, OQ-1): the brief asks for Google
 * sign-in only, and a form that does nothing is worse than no form.
 */
export function LoginPage() {
  const [params] = useSearchParams();
  const error = loginErrorMessage(params.get('error'));

  return (
    <div className="flex min-h-dvh flex-col">
      {/* Not in the Figma, whose login frame has no header: the product's name, above the card. */}
      <header className="flex h-16 items-center justify-center border-b border-line px-6">
        <Logo className="h-[1.875rem]" />
      </header>
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-(--size-login-card) rounded-xl border border-line px-6 pt-[3.25rem] pb-[3.25rem] sm:px-[3.5625rem]">
          <h1 className="text-center text-display font-bold tracking-snug text-ink">Login</h1>

          {error ? (
            <p
              role="alert"
              className="mt-6 rounded-lg bg-danger-tint px-4 py-3 text-sm text-danger"
            >
              {error}
            </p>
          ) : null}

          <div className="mt-[1.625rem]">
            <GoogleButton />
          </div>

          <p className="mt-6 text-center text-sm tracking-wide text-muted">
            Use your Google account to schedule emails and follow them as they are sent.
          </p>
        </div>
      </main>
    </div>
  );
}
