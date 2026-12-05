import React, { useId, useState } from 'react';
import PhoneInput from 'react-phone-number-input/input';
import { isAcceptedPhone } from '../utils/phone';
import { useNavigate, Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import FormField, { SubmitButton } from '../components/FormField';
import PasswordField from '../components/PasswordField';
import Captcha, { useCaptcha } from '../components/Captcha';
import { getErrorMessage } from '../utils/errorHandler';
import { isStrongPassword } from '../constants/passwordPolicy';
import usePageTitle from '../hooks/usePageTitle';

/**
 * A link inside the terms sentence. It opens in a new tab, so that the half-filled
 * form stays where it is, and says so to a screen reader.
 */
function NewTabLink({ to, children }) {
  const { t } = useTranslation();
  return (
    <Link to={to} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">
      {children}
      <span className="sr-only"> ({t('a11y.shell.opensInNewTab')})</span>
    </Link>
  );
}

/**
 * Registration page (route: /register). Collects name, email, phone, and
 * password, validates them client-side, and creates the account. If the backend
 * requires verification it redirects to the verify-email page; otherwise it
 * navigates home. The account cannot be created before the terms of use and the
 * privacy policy are accepted.
 */
export default function Register() {
  const { t } = useTranslation();
  usePageTitle(t('auth.signUp'));
  const errorId = useId();
  const termsId = useId();
  const { register } = useAuth();
  const captcha = useCaptcha();
  const [acceptTerms, setAcceptTerms] = useState(false);
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  // Which field the message is about, when the check that failed was on one field.
  const [errorField, setErrorField] = useState('');
  const [loading, setLoading] = useState(false);

  const failField = (field, message) => {
    setErrorField(field);
    setError(message);
  };
  // Ties a field to the message above the form while that field is the one in error.
  const errorProps = (field) => (errorField === field ? { 'aria-invalid': true, 'aria-describedby': errorId } : {});

  // Validates the form, registers the account, and routes to verification or home.
  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setErrorField('');
    if (!phone) return failField('phone', t('auth.phoneRequired'));
    if (!isAcceptedPhone(phone)) return failField('phone', t('security.phoneCountry'));
        if (!isStrongPassword(password)) return failField('password', t('auth.passwordPolicy'));
    if (password !== confirm) return failField('confirm', t('auth.passwordsDoNotMatch'));
    if (!acceptTerms) return failField('terms', t('security.terms.required'));
    setLoading(true);
    try {
      const res = await captcha.run(() =>
        register({ name, email, password, phone, acceptTerms: true, captchaToken: captcha.token || undefined })
      );
      if (res?.requiresVerification) {
        navigate('/verify-email', {
          state: { email: email.trim(), emailQueued: res?.emailQueued === true },
        });
        return;
      }
      navigate('/');
    } catch (err) {
      setError(getErrorMessage(err, t('auth.registrationFailed')));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden min-h-[70vh] flex items-center justify-center px-4">
      <form onSubmit={onSubmit} className="w-full max-w-md surface-card rounded-2xl shadow p-6 space-y-4 animate-fade-up min-w-0">
        <h1 className="text-2xl font-bold text-center">{t('auth.signUp')}</h1>
        {error && <div id={errorId} role="alert" className="text-red-600 text-sm text-center">{error}</div>}

        <FormField label={t('auth.fullName')} type="text" required value={name} onChange={setName} autoComplete="name" />
        <FormField label={t('auth.email')} type="email" required value={email} onChange={setEmail} autoComplete="email" />

        <label className="block">
          <span className="block text-sm text-gray-600">{t('auth.phone')}</span>
          <PhoneInput
            country="IL"
            value={phone}
            onChange={(value) => setPhone(value || '')}
            placeholder="+972XXXXXXXXX"
            required
            {...errorProps('phone')}
            className="mt-1 w-full border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <span className="text-xs text-gray-500">{t('auth.weWillSendSMS')}</span>
        </label>

        <PasswordField label={t('auth.password')} value={password} onChange={setPassword} required autoComplete="new-password" invalid={errorField === 'password'} describedBy={errorField === 'password' ? errorId : undefined} />
        <FormField label={t('auth.confirmPassword')} type="password" required value={confirm} onChange={setConfirm} autoComplete="new-password" {...errorProps('confirm')} />

        <div className="flex items-start gap-3">
          <input
            id={termsId}
            type="checkbox"
            required
            checked={acceptTerms}
            onChange={(e) => setAcceptTerms(e.target.checked)}
            {...errorProps('terms')}
            className="h-6 w-6 shrink-0 rounded border-gray-400 accent-blue-600"
          />
          <label htmlFor={termsId} className="min-w-0 text-start text-sm font-normal text-gray-700">
            <Trans
              t={t}
              i18nKey="security.terms.accept"
              components={{ terms: <NewTabLink to="/terms" />, privacy: <NewTabLink to="/privacy" /> }}
            />
          </label>
        </div>

        <Captcha {...captcha.props} />

        <SubmitButton disabled={loading || !acceptTerms || captcha.missing} className="bg-green-700 hover:bg-green-800">
          {loading ? t('auth.registering') : t('auth.registerButton')}
        </SubmitButton>

        <p className="text-sm text-center text-gray-600">
          {t('auth.alreadyHaveAccount')} <Link to="/login" className="text-blue-600 underline">{t('auth.signInLink')}</Link>
        </p>
      </form>
    </section>
  );
}
