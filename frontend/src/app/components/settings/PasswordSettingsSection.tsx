"use client";

import { useState } from "react";
import { authInputUIClassName, InputUI, PillButtonUI, GlassCardUI } from "@mike/ui";
import {
  MIN_PASSWORD_LENGTH,
  isPasswordTooLong,
  maximumPasswordMessage,
  minimumPasswordMessage,
} from "@/app/components/auth/passwordPolicy";
import {
  PASSWORD_LENGTH_MESSAGE,
  authMessages,
} from "@/app/lib/authMessages";
import { Modal } from "@/app/components/modals/Modal";
import { useAuth } from "@/app/contexts/AuthContext";
import { useUserProfile } from "@/app/contexts/UserProfileContext";
import {
  UserVisibleError,
  describeError,
  supportMailtoFor,
  type UserFacingError,
} from "@/app/lib/userFacingError";
import { SettingsHeading } from "./SettingsHeading";
import { SettingsRow } from "./SettingsRow";
import { SettingsDescription, SettingsLabel } from "./SettingsText";
import { FieldLabel } from "@/app/components/ui/form-field";
import { MfaVerificationPopup } from "@/app/components/popups/MfaVerificationPopup";

/** The shared auth table with this section's deltas, keyed by the `code`
 *  GoTrue returns from `PATCH /api/auth/password`. */
const SET_PASSWORD_ERROR_MESSAGES = authMessages({
  validation_failed: PASSWORD_LENGTH_MESSAGE,
  invalid_request: PASSWORD_LENGTH_MESSAGE,
  reauthentication_needed: "Log in again before setting a password.",
});
const CHANGE_PASSWORD_ERROR_MESSAGES = authMessages({
  validation_failed: PASSWORD_LENGTH_MESSAGE,
  invalid_request: PASSWORD_LENGTH_MESSAGE,
  reauthentication_needed: "Log in again before changing your password.",
});

/**
 * Sets the first password of an account created with Google, or changes the
 * password of a signed-in account in place. The change needs no email: this
 * deployment sends none, so a reset link would never arrive. A forgotten
 * password still goes through the sign-in page's reset flow.
 */

export function PasswordSettingsSection() {
  const { user, setPassword } = useAuth();
  const { profile, syncPasswordSet } = useUserProfile();
  const [setPasswordOpen, setSetPasswordOpen] = useState(false);
  const [password, setPasswordValue] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordSetError, setPasswordSetError] =
    useState<UserFacingError | null>(null);
  const [passwordStatus, setPasswordStatus] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);

  const needsInitialPassword =
    user?.createdWithGoogle === true && profile?.passwordSet !== true;
  const actionLabel = needsInitialPassword ? "Set password" : "Change password";
  const failureAction = needsInitialPassword
    ? "set your password"
    : "change your password";

  async function savePassword() {
    setPasswordSetError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setPasswordSetError(localPasswordError(`${minimumPasswordMessage}.`));
      return;
    }
    if (isPasswordTooLong(password)) {
      setPasswordSetError(localPasswordError(maximumPasswordMessage));
      return;
    }
    if (password !== confirmPassword) {
      setPasswordSetError(localPasswordError("The two passwords don't match."));
      return;
    }

    setPasswordSaving(true);
    setPasswordStatus(null);
    try {
      await setPassword(password);
      if (needsInitialPassword) {
        const synced = await syncPasswordSet();
        if (!synced) {
          throw new UserVisibleError(
            "Your password was set, but its account status could not be refreshed. Reload the page and try again.",
          );
        }
      }
      setPasswordValue("");
      setConfirmPassword("");
      setSetPasswordOpen(false);
      setPasswordStatus(
        needsInitialPassword
          ? "Password added to your account."
          : "Password changed.",
      );
    } catch (error) {
      // An account with an authenticator proves it before a password is
      // added. As elsewhere in Settings, the form gives way to the existing
      // verification popup, which steps the session up and retries.
      const code = (error as { code?: unknown })?.code;
      if (code === "insufficient_aal" || code === "mfa_verification_required") {
        setSetPasswordOpen(false);
        setMfaRequired(true);
        return;
      }
      // GoTrue's own wording ("Password should be at least 6 characters")
      // contradicts Mike's policy, so the code decides the text instead.
      setPasswordSetError(
        describeError(error, {
          action: failureAction,
          codeMessages: needsInitialPassword
            ? SET_PASSWORD_ERROR_MESSAGES
            : CHANGE_PASSWORD_ERROR_MESSAGES,
          fallback: needsInitialPassword
            ? "Unable to set your password. Try again."
            : "Unable to change your password. Try again.",
        }),
      );
    } finally {
      setPasswordSaving(false);
    }
  }

  /** A failure the form found itself; the text is already user-facing. */
  function localPasswordError(message: string): UserFacingError {
    return describeError(new UserVisibleError(message, { kind: "validation" }), {
      action: failureAction,
    });
  }

  function closeSetPassword() {
    if (passwordSaving) return;
    setSetPasswordOpen(false);
    setPasswordSetError(null);
    setPasswordValue("");
    setConfirmPassword("");
  }

  return (
    <section className="space-y-3">
      <SettingsHeading id="password">Password</SettingsHeading>
      <GlassCardUI>
        <SettingsRow>
          <div className="min-w-0 space-y-1">
            <SettingsLabel>{actionLabel}</SettingsLabel>
            <SettingsDescription>
              {needsInitialPassword
                ? "Add a password to sign in with your email and change your account email."
                : "Choose a new password to sign in with."}
            </SettingsDescription>
            {passwordStatus && (
              <p className="text-xs text-gray-500">{passwordStatus}</p>
            )}
          </div>
          <PillButtonUI
            tone="black"
            size="sm"
            onClick={() => setSetPasswordOpen(true)}
            disabled={!user?.email || passwordSaving}
            className="shrink-0"
          >
            {actionLabel}
          </PillButtonUI>
        </SettingsRow>
      </GlassCardUI>

      <Modal
        open={setPasswordOpen}
        onClose={closeSetPassword}
        breadcrumbs={["Security", actionLabel]}
        size="sm"
        className="h-auto"
        cancelAction={{
          label: "Cancel",
          onClick: closeSetPassword,
          disabled: passwordSaving,
        }}
        primaryAction={{
          label: passwordSaving
            ? needsInitialPassword
              ? "Setting..."
              : "Changing..."
            : actionLabel,
          onClick: () => void savePassword(),
          disabled: passwordSaving || !password || !confirmPassword,
        }}
      >
        <div className="space-y-4 pb-5">
          <p className="text-sm text-gray-500">
            Use at least {MIN_PASSWORD_LENGTH} characters.
          </p>
          <div>
            <FieldLabel htmlFor="new-account-password">
              {needsInitialPassword ? "Password" : "New password"}
            </FieldLabel>
            <InputUI
              id="new-account-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPasswordValue(event.target.value)}
              className={`w-full ${authInputUIClassName}`}
            />
          </div>
          <div>
            <FieldLabel htmlFor="confirm-account-password">
              {needsInitialPassword ? "Confirm password" : "Confirm new password"}
            </FieldLabel>
            <InputUI
              id="confirm-account-password"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              className={`w-full ${authInputUIClassName}`}
            />
          </div>
          {passwordSetError && (
            <p className="text-sm text-red-600" role="alert">
              {passwordSetError.message}
              {passwordSetError.supportable && (
                <a
                  href={supportMailtoFor(
                    passwordSetError,
                    needsInitialPassword
                      ? "Failed to set an account password."
                      : "Failed to change the account password.",
                  )}
                  className="ml-2 underline underline-offset-2"
                >
                  Contact support
                </a>
              )}
            </p>
          )}
        </div>
      </Modal>
      <MfaVerificationPopup
        open={mfaRequired}
        onCancel={() => {
          setMfaRequired(false);
          setPasswordValue("");
          setConfirmPassword("");
        }}
        onVerified={() => {
          // Back in the form, so a failure of the retry is shown where the
          // password was typed.
          setMfaRequired(false);
          setSetPasswordOpen(true);
          void savePassword();
        }}
      />
    </section>
  );
}
