import { SignInProviderHintProvider } from "@/app/contexts/SignInProviderHintContext";
import { cachedSignInProviderHint } from "@/app/lib/signInProviderHint";

export default async function SignupLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    return (
        <SignInProviderHintProvider hint={await cachedSignInProviderHint()}>
            {children}
        </SignInProviderHintProvider>
    );
}
