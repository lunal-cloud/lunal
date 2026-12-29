import { Image } from 'expo-image'
import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import Animated, { FadeIn } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AppleIcon, GitHubIcon, GoogleIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import Intro from '@/components/onboarding/Intro'
import { Text } from '@/components/Text'
import TextField from '@/components/TextField'
import { type AuthResult, useEmailAuth } from '@/hooks/useEmailAuth'
import { type OAuthProvider, useOAuth } from '@/hooks/useOAuth'
import { takeAuthNotice } from '@/lib/authNotice'
import { isWelcomed } from '@/lib/goals'
import { openPage, PRIVACY_URL, TERMS_URL } from '@/lib/legal'
import { useColors } from '@/lib/theme'

/**
 * signin / signup: email and password, then Apple, Google and GitHub.
 * verify: a 6-digit code, for a new account's email or a sign-in's second factor.
 * forgot / reset: a code by email, then a new password.
 */
type Step = 'signin' | 'signup' | 'verify' | 'forgot' | 'reset'
type CodeFor = 'signup' | 'signin'

/** Signed out: what Lunal does the first time on this phone, then signing in. */
export default function SignedOut() {
  const [step, setStep] = useState<'intro' | 'signin' | 'signup'>(isWelcomed() ? 'signin' : 'intro')
  if (step === 'intro') return <Intro onDone={setStep} />
  return (
    <Animated.View entering={FadeIn.duration(220)} style={{ flex: 1 }}>
      <SignIn first={step} />
    </Animated.View>
  )
}

function SignIn({ first }: { first: 'signin' | 'signup' }) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  const auth = useEmailAuth()
  const { signInWith, pending: oauthPending } = useOAuth()

  const [step, setStep] = useState<Step>(first)
  const [codeFor, setCodeFor] = useState<CodeFor>('signup')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const notice = takeAuthNotice()
    if (notice) setError(notice)
  }, [])

  const go = (next: Step) => {
    setStep(next)
    setError(null)
    setMessage(null)
    setCode('')
  }

  /** Runs one auth call; a code to enter moves to `onCode`. Signed in: the root guard takes over. */
  const run = async (call: () => Promise<AuthResult>, onCode?: () => void) => {
    setBusy(true)
    setError(null)
    try {
      const result = await call()
      if (!result.ok) setError(result.message)
      else if (result.status === 'verify_code') {
        setMessage(result.message)
        setCode('')
        onCode?.()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const oauth = async (provider: OAuthProvider) => {
    setError(null)
    const failure = await signInWith(provider)
    if (failure) setError(failure)
  }

  const trimmedEmail = email.trim()
  const canSubmitCredentials = trimmedEmail.length > 3 && password.length > 0
  const codeReady = code.trim().length === 6

  const submitCredentials = () => {
    if (step === 'signup') {
      void run(
        () => auth.signUpWithEmail(trimmedEmail, password),
        () => {
          setCodeFor('signup')
          setStep('verify')
        },
      )
    } else {
      void run(
        () => auth.signInWithEmail(trimmedEmail, password),
        () => {
          setCodeFor('signin')
          setStep('verify')
        },
      )
    }
  }

  const title = {
    signin: 'Sign in',
    signup: 'Create your account',
    verify: 'Check your email',
    forgot: 'Reset your password',
    reset: 'Choose a new password',
  }[step]

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.background }} behavior="padding">
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.content}>
          <View style={styles.brand}>
            <View style={styles.brandRow}>
              <Image source={require('@/assets/images/logo.webp')} style={[styles.logo, { borderColor: c.border }]} />
              <Text style={[styles.wordmark, { color: c.foreground }]}>Lunal</Text>
            </View>
            <Text style={[styles.tagline, { color: c.fgMuted }]}>Run your coding agents in the cloud.</Text>
          </View>

          <Text style={[styles.title, { color: c.foreground }]}>{title}</Text>
          {message ? <Text style={[styles.message, { color: c.fgMuted }]}>{message}</Text> : null}

          {(step === 'signin' || step === 'signup') && (
            <>
              <View style={styles.stack}>
                <TextField
                  label="Email"
                  value={email}
                  onChangeText={setEmail}
                  placeholder="you@example.com"
                  keyboardType="email-address"
                  autoComplete="email"
                  textContentType="emailAddress"
                  returnKeyType="next"
                />
                <TextField
                  label="Password"
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoComplete={step === 'signup' ? 'new-password' : 'current-password'}
                  textContentType={step === 'signup' ? 'newPassword' : 'password'}
                  returnKeyType="go"
                  onSubmitEditing={() => canSubmitCredentials && submitCredentials()}
                />
                <Button
                  label={step === 'signup' ? 'Create account' : 'Sign in'}
                  loading={busy}
                  disabled={!canSubmitCredentials || !!oauthPending}
                  onPress={submitCredentials}
                />
              </View>

              {step === 'signin' && <Link label="Forgot password?" onPress={() => go('forgot')} />}

              <View style={styles.divider}>
                <View style={[styles.rule, { backgroundColor: c.border }]} />
                <Text style={[styles.or, { color: c.fgSubtle }]}>or</Text>
                <View style={[styles.rule, { backgroundColor: c.border }]} />
              </View>

              <View style={styles.stack}>
                <Button
                  label="Continue with Apple"
                  icon={<AppleIcon color={c.foreground} />}
                  variant="secondary"
                  loading={oauthPending === 'oauth_apple'}
                  disabled={busy || !!oauthPending}
                  onPress={() => void oauth('oauth_apple')}
                />
                <Button
                  label="Continue with Google"
                  icon={<GoogleIcon />}
                  variant="secondary"
                  loading={oauthPending === 'oauth_google'}
                  disabled={busy || !!oauthPending}
                  onPress={() => void oauth('oauth_google')}
                />
                <Button
                  label="Continue with GitHub"
                  icon={<GitHubIcon color={c.foreground} />}
                  variant="secondary"
                  loading={oauthPending === 'oauth_github'}
                  disabled={busy || !!oauthPending}
                  onPress={() => void oauth('oauth_github')}
                />
              </View>

              <Link
                label={step === 'signin' ? "Don't have an account? Sign up" : 'Already have an account? Sign in'}
                onPress={() => go(step === 'signin' ? 'signup' : 'signin')}
              />
              <Text style={[styles.legal, { color: c.fgSubtle }]}>
                By continuing you agree to the{' '}
                <Text accessibilityRole="link" onPress={() => openPage(TERMS_URL)} style={styles.legalLink}>
                  Terms
                </Text>{' '}
                and{' '}
                <Text accessibilityRole="link" onPress={() => openPage(PRIVACY_URL)} style={styles.legalLink}>
                  Privacy Policy
                </Text>
                .
              </Text>
            </>
          )}

          {step === 'verify' && (
            <View style={styles.stack}>
              <TextField
                label="Code"
                value={code}
                onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                maxLength={6}
                autoFocus
              />
              <Button
                label="Verify"
                loading={busy}
                disabled={!codeReady}
                onPress={() => void run(() => (codeFor === 'signup' ? auth.verifySignUpCode(code) : auth.verifySignInCode(code)))}
              />
              <Link
                label="Send a new code"
                onPress={() => void run(() => (codeFor === 'signup' ? auth.resendSignUpCode() : auth.resendSignInCode()))}
              />
              <Link label="Back" onPress={() => go(codeFor === 'signup' ? 'signup' : 'signin')} />
            </View>
          )}

          {step === 'forgot' && (
            <View style={styles.stack}>
              <TextField
                label="Email"
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                keyboardType="email-address"
                autoComplete="email"
                textContentType="emailAddress"
              />
              <Button
                label="Send code"
                loading={busy}
                disabled={trimmedEmail.length < 4}
                onPress={() =>
                  void run(
                    () => auth.sendPasswordResetCode(trimmedEmail),
                    () => setStep('reset'),
                  )
                }
              />
              <Link label="Back to sign in" onPress={() => go('signin')} />
            </View>
          )}

          {step === 'reset' && (
            <View style={styles.stack}>
              <TextField
                label="Code"
                value={code}
                onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                maxLength={6}
              />
              <TextField
                label="New password"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoComplete="new-password"
                textContentType="newPassword"
              />
              <Button
                label="Reset password"
                loading={busy}
                disabled={!codeReady || password.length === 0}
                onPress={() =>
                  void run(
                    () => auth.resetPassword(code, password),
                    () => {
                      setCodeFor('signin')
                      setStep('verify')
                    },
                  )
                }
              />
              <Link label="Back to sign in" onPress={() => go('signin')} />
            </View>
          )}

          {error ? (
            <Text accessibilityRole="alert" style={[styles.error, { color: c.danger }]}>
              {error}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

function Link({ label, onPress }: { label: string; onPress: () => void }) {
  const c = useColors()
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8} style={styles.link}>
      {({ pressed }) => <Text style={[styles.linkText, { color: pressed ? c.foreground : c.fgMuted }]}>{label}</Text>}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 24 },
  content: { width: '100%', maxWidth: 380, alignSelf: 'center', gap: 16 },
  brand: { gap: 6, marginBottom: 8 },
  brandRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  logo: { width: 40, height: 40, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  wordmark: { fontSize: 22, lineHeight: 24, fontWeight: '600', letterSpacing: -0.4 },
  legal: { fontSize: 12.5, lineHeight: 18, textAlign: 'center' },
  legalLink: { textDecorationLine: 'underline' },
  tagline: { fontSize: 14 },
  title: { fontSize: 17, fontWeight: '600' },
  message: { fontSize: 14, lineHeight: 20, marginTop: -8 },
  stack: { gap: 12 },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  or: { fontSize: 12.5 },
  link: { alignSelf: 'center', paddingVertical: 2 },
  linkText: { fontSize: 13.5 },
  error: { fontSize: 13.5, lineHeight: 19, textAlign: 'center' },
})
