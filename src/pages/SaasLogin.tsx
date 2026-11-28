import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Loader2, Shield } from 'lucide-react';
import { useSaasAuth } from '../saas/SaasAuthContext';

export default function SaasLogin() {
  const navigate = useNavigate();
  const { saasUser, saasTenant, loginWithEmail, loginWithGoogle } = useSaasAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Entrar | Eu Adoro Isso SaaS';
  }, []);

  const routeAfterAuth = (user: { isSuperAdmin: boolean; tenantId: string }, tenantSlug?: string) => {
    if (user.isSuperAdmin) {
      navigate('/superadmin');
      return;
    }
    const slug = tenantSlug || user.tenantId;
    if (!slug || slug === 'default' || slug === 'main') {
      navigate('/admin');
    } else {
      navigate(`/s/${slug}/admin`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const result = await loginWithEmail(email, password);
      routeAfterAuth(result.user, result.tenant?.slug);
    } catch (err: any) {
      setError(err?.message || 'Credenciais inválidas.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setError('');
    setGoogleLoading(true);
    try {
      const result = await loginWithGoogle();
      routeAfterAuth(result.user, result.tenant?.slug);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível concluir o login com Google.');
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-stone-900 font-[var(--font-saas-body)] flex flex-col">
      <header className="border-b border-stone-200 bg-[#FAF9F6]">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link to="/" className="text-lg font-extrabold tracking-tight text-stone-950 font-[var(--font-saas-display)] whitespace-nowrap">
            Eu Adoro Isso
          </Link>
          <Link
            to="/cadastro"
            className="px-4 py-2 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] rounded-lg transition-colors whitespace-nowrap"
          >
            Criar minha loja
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="max-w-md w-full bg-white border border-stone-200 rounded-xl p-8">
          <h1 className="text-2xl font-bold text-stone-950 font-[var(--font-saas-display)] mb-1.5">
            Acessar sua loja
          </h1>
          <p className="text-sm text-stone-600 mb-6">
            Entre com o e-mail e senha do seu estabelecimento ou com sua conta Google de administrador.
          </p>

          {saasUser && (
            <div className="mb-5 p-3.5 rounded-lg bg-stone-50 border border-stone-200 text-xs text-stone-700 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-stone-900 truncate">Conectado como {saasUser.email}</p>
                <p className="text-stone-500 truncate">
                  {saasUser.isSuperAdmin ? 'Super Admin da Plataforma' : saasTenant?.name || saasUser.tenantId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => routeAfterAuth(saasUser, saasTenant?.slug)}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-md whitespace-nowrap cursor-pointer"
              >
                Abrir painel
              </button>
            </div>
          )}

          {error && (
            <div className="mb-5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5">E-mail</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="voce@sualoja.com.br"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5">Senha</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C2410C]/20 focus:border-[#C2410C]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#C2410C] hover:bg-[#9A3412] disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Entrando...</span>
                </>
              ) : (
                <>
                  <span>Entrar no painel</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <div className="my-6 flex items-center gap-3 text-xs text-stone-400">
            <div className="flex-1 h-px bg-stone-200" />
            <span>ou</span>
            <div className="flex-1 h-px bg-stone-200" />
          </div>

          <button
            type="button"
            onClick={handleGoogle}
            disabled={googleLoading}
            className="w-full py-2.5 px-4 text-sm font-semibold text-stone-800 bg-white hover:bg-stone-50 border border-stone-300 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            {googleLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Shield className="w-4 h-4 text-[#C2410C]" />
            )}
            <span>Entrar com Google (Super Admin / Master)</span>
          </button>

          <p className="mt-6 text-center text-xs text-stone-500">
            Ainda não tem uma loja?{' '}
            <Link to="/cadastro" className="font-semibold text-[#C2410C] hover:underline">
              Criar grátis por 14 dias
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
