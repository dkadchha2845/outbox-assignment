import googleG from '../../assets/google-g.svg';
import { GOOGLE_LOGIN_URL } from '../../services/auth';

/**
 * "Login with Google", as the Figma draws it.
 *
 * It is a link, not a button with a click handler: signing in is the browser
 * going to the API, which sends it to Google and, afterwards, back here.
 * Nothing about it is a request this page makes, so there is nothing for this
 * page to get wrong, and it works with JavaScript's part in it at zero.
 */
export function GoogleButton() {
  return (
    <a
      href={GOOGLE_LOGIN_URL}
      className="flex h-(--size-button) w-full items-center justify-center gap-3 rounded-lg bg-primary-tint text-base tracking-tight text-ink transition-colors hover:bg-primary-tint/70"
    >
      <img src={googleG} alt="" className="size-[1.125rem]" />
      Login with Google
    </a>
  );
}
