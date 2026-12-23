/**
 * DERIV PRO BOT — AUTENTICAÇÃO, ONBOARDING, PERSISTÊNCIA POR UTILIZADOR E PAINEL ADM
 * Segurança: Toda validação de sessão, OTP, código ADM, cota IA, banimentos e encriptação PAT
 * ocorre exclusivamente no servidor. Nenhuma credencial sensível é exposta ao cliente.
 */
(function (window) {
  'use strict';

  const COUNTRIES = [
    'Angola', 'Brasil', 'Cabo Verde', 'Guiné-Bissau', 'Moçambique', 'Portugal',
    'São Tomé e Príncipe', 'Timor-Leste', 'África do Sul', 'Alemanha', 'Argentina',
    'Austrália', 'Bélgica', 'Canadá', 'Chile', 'Colômbia', 'Espanha',
    'Estados Unidos', 'França', 'Índia', 'Indonésia', 'Itália', 'Japão',
    'Malásia', 'México', 'Nigéria', 'Países Baixos', 'Quénia', 'Reino Unido',
    'Suíça', 'Outro'
  ];

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('pt-PT', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (_) {
      return String(iso);
    }
  }

  const SESSION_TOKEN_STORAGE_KEY = 'dpb_session_token';

  function getClientSessionToken() {
    try {
      return sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || '';
    } catch (_) {
      return '';
    }
  }

  function setClientSessionToken(token) {
    try {
      if (token) {
        sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
        localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
      }
    } catch (_) {}
  }

  function clearClientSessionToken() {
    try {
      sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
      localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem('dpb_auth_provider');
    } catch (_) {}
  }

  async function apiJson(url, options = {}) {
    const token = getClientSessionToken();
    const headers = {
      'Content-Type': 'application/json',
      ...(token ? { 'x-session-token': token } : {}),
      ...(options.headers || {})
    };
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Erro HTTP ${res.status}`);
      err.status = res.status;
      err.code = data.code || null;
      err.data = data;
      throw err;
    }
    return data;
  }

  const AuthSystem = {
    initialized: false,
    authenticated: false,
    subjectType: null, // 'user' | 'admin'
    user: null,
    quota: null,
    capabilities: { emailConfigured: false, smsConfigured: false },
    workspaceSyncTimer: null,
    lastSyncedPayloadHash: '',
    authMode: 'user', // 'user' | 'admin'
    authProvider: null, // 'google' | 'otp' | null
    otpStep: false,
    pendingEmail: '',
    pendingIntent: 'login',
    adminActiveTab: 'overview',
    adminPreviewNormalMode: false,
    adminInboxBadge: 0,
    cachedAdminUsers: [],
    cachedAdminRequests: [],
    activeBanTargetUser: null,
    activeRequestModalItem: null,

    getSessionHeaders() {
      const token = getClientSessionToken();
      return token ? { 'x-session-token': token } : {};
    },

    async init(retryAttempt = 0) {
      if (this.initialized && retryAttempt === 0) return;
      this.initialized = true;
      if (retryAttempt === 0) {
        this.populateCountrySelect();
        this.bindBeforeUnload();
      }

      try {
        const me = await apiJson('/api/auth/me', { method: 'GET' });
        this.capabilities = me.capabilities || { emailConfigured: false, smsConfigured: false, googleConfigured: true };
        this.renderAuthCapabilitiesNotice();

        if (!me.authenticated) {
          clearClientSessionToken();
          this.showAuthGate('user');
          return;
        }

        if (me.subjectType === 'admin') {
          this.authenticated = true;
          this.subjectType = 'admin';
          this.user = null;
          this.quota = me.quota;
          apiJson('/api/auth/refresh', { method: 'POST', body: '{}' }).catch(() => {});
          this.enterAdminConsole();
          return;
        }

        this.authenticated = true;
        this.subjectType = 'user';
        try {
          this.authProvider = sessionStorage.getItem('dpb_auth_provider') || null;
        } catch (_) {}
        this.user = me.user;
        this.quota = me.quota;
        apiJson('/api/auth/refresh', { method: 'POST', body: '{}' }).catch(() => {});
        await this.routeAuthenticatedUser(me);
      } catch (err) {
        const isAuthRejected = err && (err.status === 401 || err.status === 403);
        const hasToken = Boolean(getClientSessionToken());
        if (!isAuthRejected && hasToken && retryAttempt < 2) {
          console.warn(`[AuthSystem init retry ${retryAttempt + 1}/2]:`, err?.message || err);
          setTimeout(() => this.init(retryAttempt + 1), 700 * (retryAttempt + 1));
          return;
        }
        console.error('[AuthSystem init error]:', err);
        if (isAuthRejected || !hasToken) {
          clearClientSessionToken();
        }
        this.showAuthGate('user');
      }
    },

    getScopedStorageKey() {
      if (this.subjectType === 'user' && this.user?.id) {
        return `deriv_pro_user_${this.user.id}`;
      }
      if (this.subjectType === 'admin') {
        return 'deriv_pro_admin_sandbox';
      }
      return 'deriv_pro_guest';
    },

    isApiAllowed() {
      if (this.subjectType === 'admin') return true;
      if (!this.user) return false;
      if (this.user.age === null || this.user.age === undefined) return false;
      return Number(this.user.age) >= 18;
    },

    bindBeforeUnload() {
      window.addEventListener('beforeunload', () => {
        if (this.authenticated && this.subjectType === 'user') {
          try {
            if (window.state?.authWs) {
              try { window.state.authWs.close(); } catch (_) {}
            }
          } catch (_) {}
        }
      });
    },

    populateCountrySelect() {
      const sel = document.getElementById('profileCountrySelect');
      if (!sel) return;
      sel.innerHTML = '<option value="">Selecione o seu país...</option>' +
        COUNTRIES.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    },

    hideAllShells() {
      const app = document.getElementById('appShell');
      const gate = document.getElementById('authGateOverlay');
      const adm = document.getElementById('adminConsoleScreen');
      const admBanner = document.getElementById('adminReturnBanner');
      if (app) app.style.display = 'none';
      if (gate) gate.style.display = 'none';
      if (adm) adm.style.display = 'none';
      if (admBanner) admBanner.style.display = 'none';
      if (window.MobileRadialMenu && typeof window.MobileRadialMenu.syncVisibility === 'function') {
        window.MobileRadialMenu.syncVisibility();
      }
    },

    showAuthGate(mode = 'user') {
      this.hideAllShells();
      this.authMode = mode === 'admin' ? 'admin' : 'user';
      this.otpStep = false;
      const gate = document.getElementById('authGateOverlay');
      if (gate) gate.style.display = 'flex';

      this.switchAuthView(this.authMode);
      this.renderAuthCapabilitiesNotice();
      const userCard = document.getElementById('authCardUser');
      const welcomeCard = document.getElementById('onboardingWelcomeCard');
      const profileCard = document.getElementById('onboardingProfileCard');
      if (userCard) userCard.style.display = 'block';
      if (welcomeCard) welcomeCard.style.display = 'none';
      if (profileCard) profileCard.style.display = 'none';
    },

    renderAuthCapabilitiesNotice() {
      const el = document.getElementById('authCapabilityNotice');
      if (!el) return;
      const caps = this.capabilities || {};
      if (!caps.emailConfigured) {
        el.style.display = 'block';
        el.innerHTML = 'ℹ️ <b>Entrada recomendada via Google.</b> O código OTP por e-mail depende de servidor SMTP/Resend configurado no ambiente.';
      } else {
        el.style.display = 'none';
        el.innerHTML = '';
      }
    },

    switchAuthView(mode) {
      this.authMode = mode === 'admin' ? 'admin' : 'user';
      const optA = document.getElementById('authOptionAPanel');
      const optB = document.getElementById('authOptionBPanel');
      const tabA = document.getElementById('authTabUserBtn');
      const tabB = document.getElementById('authTabAdminBtn');

      if (optA) optA.style.display = this.authMode === 'user' ? 'block' : 'none';
      if (optB) optB.style.display = this.authMode === 'admin' ? 'block' : 'none';
      if (tabA) tabA.className = this.authMode === 'user' ? 'auth-tab-btn active' : 'auth-tab-btn';
      if (tabB) tabB.className = this.authMode === 'admin' ? 'auth-tab-btn active admin-tab' : 'auth-tab-btn admin-tab';

      this.setAuthFeedback('');
      this.setAdminLoginFeedback('');
      if (this.authMode === 'admin') {
        const inp = document.getElementById('adminCodeInput');
        if (inp) {
          inp.value = '';
          setTimeout(() => inp.focus(), 60);
        }
      }
    },

    setAuthFeedback(msg, type = 'info') {
      const box = document.getElementById('authUserFeedback');
      if (!box) return;
      if (!msg) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      box.style.display = 'block';
      box.className = `auth-feedback ${type}`;
      box.innerHTML = msg;
    },

    setAdminLoginFeedback(msg, type = 'error') {
      const box = document.getElementById('authAdminFeedback');
      if (!box) return;
      if (!msg) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      if (box) box.style.display = 'block';
      box.className = `auth-feedback ${type}`;
      box.innerHTML = msg;
    },

    toggleOtpFallback() {
      const box = document.getElementById('authEmailOtpCollapsible');
      if (!box) return;
      const open = box.style.display === 'none' || !box.style.display;
      box.style.display = open ? 'block' : 'none';
      if (open) {
        const inp = document.getElementById('authEmailInput');
        if (inp) setTimeout(() => inp.focus(), 50);
      }
    },

    async loginWithGoogle() {
      const btn = document.getElementById('googleSignInBtn');
      if (btn) btn.disabled = true;
      this.setAuthFeedback('A abrir autenticação da conta Google...', 'info');

      try {
        let authMod = window.FirebaseGoogleAuth;
        if (!authMod) {
          for (let i = 0; i < 30; i++) {
            await new Promise(r => setTimeout(r, 100));
            if (window.FirebaseGoogleAuth) {
              authMod = window.FirebaseGoogleAuth;
              break;
            }
          }
        }
        if (!authMod || typeof authMod.signInWithGoogle !== 'function') {
          throw new Error('Módulo de autenticação Google ainda não está pronto. Atualize a página e tente novamente.');
        }

        const googleRes = await authMod.signInWithGoogle();
        this.setAuthFeedback('Conta Google confirmada. A validar sessão segura...', 'info');

        const res = await apiJson('/api/auth/google', {
          method: 'POST',
          body: JSON.stringify({ idToken: googleRes.idToken })
        });
        if (res.sessionToken) setClientSessionToken(res.sessionToken);

        this.authenticated = true;
        this.subjectType = 'user';
        this.authProvider = 'google';
        try { sessionStorage.setItem('dpb_auth_provider', 'google'); } catch (_) {}
        this.user = res.user;
        this.quota = res.quota;
        this.capabilities = res.capabilities || this.capabilities;
        if (window.FirebaseSync?.ensureUserProfile) {
          window.FirebaseSync.ensureUserProfile({
            name: res.user?.name || googleRes.displayName || '',
            email: res.user?.email || googleRes.email || ''
          }).catch(() => {});
        }
        await this.routeAuthenticatedUser(res);
      } catch (err) {
        this.setAuthFeedback(esc(err.message || 'Falha ao autenticar com a conta Google.'), 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    async requestOtp(intent) {
      const emailEl = document.getElementById('authEmailInput');
      const email = String(emailEl?.value || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        this.setAuthFeedback('Informe um endereço de e-mail válido (ex: nome@dominio.com).', 'error');
        return;
      }

      const btnLogin = document.getElementById('authLoginBtn');
      const btnReg = document.getElementById('authRegisterBtn');
      if (btnLogin) btnLogin.disabled = true;
      if (btnReg) btnReg.disabled = true;
      this.setAuthFeedback('A validar e-mail e preparar código OTP de confirmação...', 'info');

      try {
        const data = await apiJson('/api/auth/request-otp', {
          method: 'POST',
          body: JSON.stringify({ email, intent: intent || 'login' })
        });
        this.pendingEmail = email;
        this.pendingIntent = data.intentResolved || intent || 'login';
        this.otpStep = true;

        const stepEmail = document.getElementById('authStepEmail');
        const stepOtp = document.getElementById('authStepOtp');
        const targetLabel = document.getElementById('authOtpEmailDisplay');
        const devBanner = document.getElementById('authDevOtpBanner');

        if (stepEmail) stepEmail.style.display = 'none';
        if (stepOtp) stepOtp.style.display = 'block';
        if (targetLabel) {
          targetLabel.textContent = `${email} (${data.accountExists ? 'conta existente identificada' : 'nova conta'})`;
        }

        if (data.delivery === 'dev_preview' && data.devOtp && devBanner) {
          devBanner.style.display = 'block';
          devBanner.innerHTML = `
            <div style="font-weight:800;color:#ffd166;margin-bottom:4px">⚠ Modo Desenvolvimento (SMTP/Resend ainda não configurado)</div>
            <div style="font-size:11px;color:#cbd5e1">Para concluir a verificação sem servidor SMTP externo, utilize o código OTP gerado no servidor:</div>
            <div style="margin-top:6px;font-size:20px;font-weight:900;letter-spacing:6px;color:#00f5a0;font-family:monospace">${esc(data.devOtp)}</div>
          `;
        } else if (devBanner) {
          devBanner.style.display = 'none';
          devBanner.innerHTML = '';
        }

        this.setAuthFeedback(esc(data.message), 'ok');
        const otpInput = document.getElementById('authOtpInput');
        if (otpInput) {
          otpInput.value = '';
          setTimeout(() => otpInput.focus(), 60);
        }
      } catch (err) {
        this.setAuthFeedback(esc(err.message || 'Erro ao solicitar código OTP.'), 'error');
      } finally {
        if (btnLogin) btnLogin.disabled = false;
        if (btnReg) btnReg.disabled = false;
      }
    },

    backToEmailStep() {
      this.otpStep = false;
      const stepEmail = document.getElementById('authStepEmail');
      const stepOtp = document.getElementById('authStepOtp');
      const devBanner = document.getElementById('authDevOtpBanner');
      if (stepEmail) stepEmail.style.display = 'block';
      if (stepOtp) stepOtp.style.display = 'none';
      if (devBanner) devBanner.style.display = 'none';
      this.setAuthFeedback('');
    },

    async verifyOtp() {
      const otpInput = document.getElementById('authOtpInput');
      const code = String(otpInput?.value || '').trim();
      if (!/^\d{6}$/.test(code)) {
        this.setAuthFeedback('Introduza o código de confirmação de 6 dígitos.', 'error');
        return;
      }

      const verifyBtn = document.getElementById('authVerifyOtpBtn');
      if (verifyBtn) verifyBtn.disabled = true;
      this.setAuthFeedback('A validar código OTP no servidor...', 'info');

      try {
        const res = await apiJson('/api/auth/verify-otp', {
          method: 'POST',
          body: JSON.stringify({ email: this.pendingEmail, code })
        });
        if (res.sessionToken) setClientSessionToken(res.sessionToken);
        this.authenticated = true;
        this.subjectType = 'user';
        this.user = res.user;
        this.quota = res.quota;
        this.capabilities = res.capabilities || this.capabilities;
        await this.routeAuthenticatedUser(res);
      } catch (err) {
        this.setAuthFeedback(esc(err.message || 'Código OTP inválido.'), 'error');
      } finally {
        if (verifyBtn) verifyBtn.disabled = false;
      }
    },

    async loginAdmin() {
      const inp = document.getElementById('adminCodeInput');
      const code = String(inp?.value || '').trim();
      if (!code) {
        this.setAdminLoginFeedback('Introduza o código administrativo.', 'error');
        return;
      }

      const btn = document.getElementById('adminLoginSubmitBtn');
      if (btn) btn.disabled = true;
      this.setAdminLoginFeedback('A validar código administrativo no servidor...', 'info');

      try {
        const res = await apiJson('/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ code })
        });
        if (res.sessionToken) setClientSessionToken(res.sessionToken);
        if (inp) inp.value = '';
        this.authenticated = true;
        this.subjectType = 'admin';
        this.user = null;
        this.quota = { tier: 'unlimited', unlimited: true, canGenerate: true };
        this.syncGlobalRobotsCatalog({ silent: true }).catch(() => {});
        if (window.DerivAiPro?.updateAdminReportVisibility) window.DerivAiPro.updateAdminReportVisibility();
        this.enterAdminConsole();
      } catch (err) {
        this.setAdminLoginFeedback(esc(err.message || 'Código administrativo inválido.'), 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    async routeAuthenticatedUser(payload) {
      const user = payload?.user || this.user;
      if (!user) {
        this.showAuthGate('user');
        return;
      }

      if (user.onboardingStep === 'welcome') {
        if (this.authProvider === 'google' || payload?.authProvider === 'google') {
          this.showOnboardingProfile({ requireTermsCheck: true });
          return;
        }
        this.showOnboardingWelcome();
        return;
      }
      if (user.onboardingStep === 'profile') {
        this.showOnboardingProfile({ requireTermsCheck: false });
        return;
      }

      await this.enterUserPlatform(payload);
    },

    showOnboardingWelcome() {
      this.hideAllShells();
      const gate = document.getElementById('authGateOverlay');
      const authCard = document.getElementById('authCardUser');
      const welcomeCard = document.getElementById('onboardingWelcomeCard');
      const profileCard = document.getElementById('onboardingProfileCard');
      if (gate) gate.style.display = 'flex';
      if (authCard) authCard.style.display = 'none';
      if (profileCard) profileCard.style.display = 'none';
      if (welcomeCard) welcomeCard.style.display = 'block';
      const cb = document.getElementById('onboardingAcceptCheckbox');
      if (cb) cb.checked = false;
    },

    async submitOnboardingWelcome() {
      const cb = document.getElementById('onboardingAcceptCheckbox');
      const fb = document.getElementById('onboardingWelcomeFeedback');
      if (!cb?.checked) {
        if (fb) {
          fb.style.display = 'block';
          fb.textContent = 'É obrigatório ler e aceitar os termos, política de privacidade e aviso de riscos antes de iniciar.';
        }
        return;
      }
      if (fb) fb.style.display = 'none';
      const btn = document.getElementById('onboardingStartBtn');
      if (btn) btn.disabled = true;

      try {
        const res = await apiJson('/api/onboarding/accept-terms', {
          method: 'POST',
          body: JSON.stringify({ accepted: true })
        });
        this.user = res.user;
        this.showOnboardingProfile({ requireTermsCheck: false });
      } catch (err) {
        if (fb) {
          fb.style.display = 'block';
          fb.textContent = err.message || 'Erro ao registar aceitação.';
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    showOnboardingProfile(opts = {}) {
      this.hideAllShells();
      this.populateCountrySelect();
      const gate = document.getElementById('authGateOverlay');
      const authCard = document.getElementById('authCardUser');
      const welcomeCard = document.getElementById('onboardingWelcomeCard');
      const profileCard = document.getElementById('onboardingProfileCard');
      if (gate) gate.style.display = 'flex';
      if (authCard) authCard.style.display = 'none';
      if (welcomeCard) welcomeCard.style.display = 'none';
      if (profileCard) profileCard.style.display = 'block';

      const nameEl = document.getElementById('profileNameInput');
      const ageEl = document.getElementById('profileAgeInput');
      const countryEl = document.getElementById('profileCountrySelect');
      if (nameEl) nameEl.value = this.user?.name || '';
      if (ageEl) ageEl.value = this.user?.age != null ? String(this.user.age) : '';
      if (countryEl) countryEl.value = this.user?.country || '';

      const needsTerms = Boolean(opts.requireTermsCheck || !this.user?.onboardingAcceptedAt);
      const inlineBox = document.getElementById('profileInlineRisksBox');
      const inlineCb = document.getElementById('profileAcceptRisksCheckbox');
      if (inlineBox) inlineBox.style.display = needsTerms ? 'block' : 'none';
      if (inlineCb) inlineCb.checked = false;
    },

    async submitOnboardingProfile() {
      const name = String(document.getElementById('profileNameInput')?.value || '').trim();
      const ageRaw = String(document.getElementById('profileAgeInput')?.value || '').trim();
      const age = parseInt(ageRaw, 10);
      const country = String(document.getElementById('profileCountrySelect')?.value || '').trim();
      const fb = document.getElementById('onboardingProfileFeedback');

      if (name.length < 2) {
        if (fb) { fb.style.display = 'block'; fb.textContent = 'Informe o seu nome (mínimo 2 caracteres).'; }
        return;
      }
      if (!Number.isInteger(age) || age < 13 || age > 120) {
        if (fb) { fb.style.display = 'block'; fb.textContent = 'Informe uma idade válida (entre 13 e 120 anos).'; }
        return;
      }
      if (!country) {
        if (fb) { fb.style.display = 'block'; fb.textContent = 'Selecione o seu país.'; }
        return;
      }

      const needsTerms = !this.user?.onboardingAcceptedAt;
      if (needsTerms) {
        const inlineCb = document.getElementById('profileAcceptRisksCheckbox');
        if (!inlineCb?.checked) {
          if (fb) {
            fb.style.display = 'block';
            fb.textContent = 'Aceite os termos, segurança e avisos de risco para confirmar o seu perfil.';
          }
          return;
        }
      }

      if (fb) fb.style.display = 'none';
      const btn = document.getElementById('onboardingConfirmProfileBtn');
      if (btn) btn.disabled = true;

      try {
        if (needsTerms) {
          const termsRes = await apiJson('/api/onboarding/accept-terms', {
            method: 'POST',
            body: JSON.stringify({ accepted: true })
          });
          this.user = termsRes.user;
        }
        const res = await apiJson('/api/onboarding/profile', {
          method: 'POST',
          body: JSON.stringify({ name, age, country })
        });
        this.user = res.user;
        this.quota = res.quota;
        const me = await apiJson('/api/auth/me', { method: 'GET' });
        await this.enterUserPlatform(me);
      } catch (err) {
        if (fb) {
          fb.style.display = 'block';
          fb.textContent = err.message || 'Erro ao guardar perfil.';
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    async enterUserPlatform(meData) {
      this.hideAllShells();
      this.adminPreviewNormalMode = false;
      const app = document.getElementById('appShell');
      if (app) app.style.display = '';

      await this.hydrateWorkspaceFromServer(meData?.workspace);
      await this.syncGlobalRobotsCatalog({ silent: true });
      this.applyAgeRestrictionsUI();
      this.renderSidebarAccountCard();
      this.updateAiQuotaUI();
      if (window.DerivAiPro?.updateAdminReportVisibility) window.DerivAiPro.updateAdminReportVisibility();
      await this.refreshUserRequestsUI();

      // Carregar PAT encriptado apenas se >= 18 anos
      if (this.isApiAllowed()) {
        await this.loadEncryptedDerivCredentials();
      } else {
        this.resetInMemoryDerivConnection();
      }

      if (typeof window.go === 'function') window.go('dashboard');
      if (window.KaizenEngine && typeof window.KaizenEngine.onUserAuthenticated === 'function') {
        window.KaizenEngine.onUserAuthenticated();
      }
      if (window.MobileRadialMenu) {
        if (typeof window.MobileRadialMenu.refreshUserScope === 'function') {
          window.MobileRadialMenu.refreshUserScope();
        } else if (typeof window.MobileRadialMenu.syncVisibility === 'function') {
          window.MobileRadialMenu.syncVisibility();
        }
      }
    },

    resetInMemoryDerivConnection() {
      const st = window.state;
      if (!st) return;
      if (st.authWs) {
        try { st.authWs.close(); } catch (_) {}
        st.authWs = null;
      }
      st.auth = {
        status: 'disconnected',
        error: null,
        statusDetails: '',
        pat: '',
        account_id: null,
        loginid: null,
        accountType: 'demo',
        activeAccount: null,
        demoAccount: null,
        realAccount: null,
        accounts: [],
        isSandboxTest: false
      };
      const apiInput = document.getElementById('apiToken');
      if (apiInput) apiInput.value = '';
      if (st.mode === 'real' && typeof window.setOperationalMode === 'function') {
        window.setOperationalMode('simulado');
      }
      if (typeof window.renderAccountCardUI === 'function') window.renderAccountCardUI();
    },

    async hydrateWorkspaceFromServer(serverWorkspace) {
      let ws = serverWorkspace;
      if (!ws) {
        try {
          const url = this.subjectType === 'admin' ? '/api/admin/workspace' : '/api/user/workspace';
          const res = await apiJson(url, { method: 'GET' });
          ws = res.workspace;
        } catch (_) {
          ws = null;
        }
      }

      if (window.FirebaseSync?.isReady?.()) {
        try {
          const cloudWs = await window.FirebaseSync.loadCloudWorkspace();
          if (cloudWs && typeof window.FirebaseSync.mergeWorkspaces === 'function') {
            ws = window.FirebaseSync.mergeWorkspaces(ws, cloudWs);
          }
          const cloudSound = await window.FirebaseSync.loadSoundSettings().catch(() => null);
          if (cloudSound && window.TradeSoundEngine?.applySettings) {
            window.TradeSoundEngine.applySettings(cloudSound, { persist: false });
          }
        } catch (_) {}
      }

      const st = window.state;
      if (!st) return;

      // Limpar vestígios da sessão anterior antes de hidratar
      this.resetInMemoryDerivConnection();
      if (window.HybridStrategyEngine && window.HybridStrategyEngine.running) {
        try { window.HybridStrategyEngine.stop(); } catch (_) {}
      }
      if (typeof window.stopBot === 'function' && st.running) {
        try { window.stopBot('Troca de utilizador'); } catch (_) {}
      }

      // Reset base arrays cleanly before applying user data
      st.strategies = [];
      st.trash = [];
      st.logs = [];
      st.trades = Array.isArray(ws?.tradeHistory) ? ws.tradeHistory : [];
      st.hybridTrades = Array.isArray(ws?.hybridHistory) ? ws.hybridHistory : [];
      st.aiHistory = Array.isArray(ws?.aiHistory) ? ws.aiHistory : [];
      st.aiChatHistory = Array.isArray(ws?.aiChatHistory) ? ws.aiChatHistory : [];
      st.btResults = Array.isArray(ws?.backtestResults) ? ws.backtestResults : [];

      const sanitizeStrat = (item) => (typeof window.sanitizeStrategyNoInternalMartingale === 'function')
        ? window.sanitizeStrategyNoInternalMartingale(item)
        : item;
      const sanitizeRr = (rr) => {
        if (!rr || typeof rr !== 'object') return rr;
        const copy = { ...rr };
        if (copy.mgMode === 'strategy') copy.mgMode = 'dashboard';
        if (copy.mg && typeof copy.mg === 'object') {
          copy.mg = { ...copy.mg };
          if (copy.mg.mode === 'strategy') copy.mg.mode = 'dashboard';
          if (copy.mg.type === 'strategy') copy.mg.type = 'none';
        }
        return copy;
      };

      if (ws && Array.isArray(ws.strategies) && ws.strategies.length) {
        st.strategies = ws.strategies.filter(s => s && !s.deleted).map(sanitizeStrat);
      }
      if (ws && Array.isArray(ws.trash)) {
        st.trash = ws.trash.map(sanitizeStrat);
      }
      if (ws && Array.isArray(ws.logs)) {
        st.logs = ws.logs;
      }
      st.runtimeRisk = sanitizeRr(ws?.runtimeRisk || null);
      st.virtualInitial = Number(ws?.preferences?.virtualInitial ?? 100);
      st.balance = st.virtualInitial;
      st.virtualPayout = Number(ws?.preferences?.virtualPayout ?? 95);
      st.realSessionProfit = Number(ws?.preferences?.realSessionProfit ?? 0);
      st.kaizenGales = Array.isArray(ws?.preferences?.kaizenGales) ? ws.preferences.kaizenGales : [];
      st.kaizenPrefs = ws?.preferences?.kaizenPrefs || null;
      st.accumulatorsData = ws?.preferences?.accumulators || null;
      st.turbosData = ws?.preferences?.turbos || null;
      if (ws?.preferences?.soundSettings && window.TradeSoundEngine?.applySettings) {
        try { window.TradeSoundEngine.applySettings(ws.preferences.soundSettings, { persist: false }); } catch (_) {}
      }
      const fam = ws?.preferences?.activeMarketFamily;
      st.activeMarketFamily = (fam === 'accumulators' || fam === 'turbos') ? fam : 'digits';
      st.mode = 'simulado';
      st.sinais = ws?.sinais || null;
      st.multiReal = ws?.multiReal || ws?.preferences?.multiReal || null;

      if (typeof window.ensureBuiltInStrategies === 'function') {
        window.ensureBuiltInStrategies();
      }
      if (ws?.activeStrategyId) {
        const found = st.strategies.find(s => s.id === ws.activeStrategyId);
        if (found) st.activeStrategy = found;
      }

      const vInitEl = document.getElementById('virtualInitial');
      if (vInitEl) vInitEl.value = st.virtualInitial;
      const themePref = ws?.preferences?.theme;
      if (themePref && typeof window.setTheme === 'function') {
        try { window.setTheme(themePref, true); } catch (_) {}
      }

      if (window.SinaisEngine && typeof window.SinaisEngine.init === 'function') {
        try { window.SinaisEngine.init(st.sinais); } catch (_) {}
      }
      if (window.MultiRealEngine && typeof window.MultiRealEngine.init === 'function') {
        try { window.MultiRealEngine.init(st.multiReal || null); } catch (_) {}
      }
      if (window.HybridStrategyEngine && typeof window.HybridStrategyEngine.syncStrategies === 'function') {
        try { window.HybridStrategyEngine.syncStrategies(); } catch (_) {}
      }
      if (window.DerivAiPro) {
        window.DerivAiPro.chatHistory = Array.isArray(st.aiChatHistory) ? st.aiChatHistory : [];
        window.DerivAiPro.init();
      }
      if (window.KaizenEngine && typeof window.KaizenEngine.syncPrefsFromState === 'function') {
        try { window.KaizenEngine.syncPrefsFromState(); } catch (_) {}
      }
      if (window.AccumulatorsEngine && typeof window.AccumulatorsEngine.hydrateWorkspace === 'function') {
        try { window.AccumulatorsEngine.hydrateWorkspace(st.accumulatorsData); } catch (_) {}
      }
      if (window.TurbosEngine && typeof window.TurbosEngine.hydrateWorkspace === 'function') {
        try { window.TurbosEngine.hydrateWorkspace(st.turbosData); } catch (_) {}
      }
      if (window.RiseFallEngine && typeof window.RiseFallEngine.hydrateWorkspace === 'function') {
        try { window.RiseFallEngine.hydrateWorkspace(st.riseFallData); } catch (_) {}
      }
      if (typeof window.syncMarketFamilyUI === 'function') {
        try { window.syncMarketFamilyUI(st.activeMarketFamily || 'digits'); } catch (_) {}
      }

      if (typeof window.renderSaved === 'function') window.renderSaved();
      if (typeof window.updateStrategyUI === 'function') window.updateStrategyUI();
      if (typeof window.fillConfig === 'function') window.fillConfig();
      if (typeof window.renderLogs === 'function') window.renderLogs();
      if (typeof window.updateStats === 'function') window.updateStats();

      // Persistir cache local isolado por userId/admin
      this.writeLocalScopedCache();
      if (window.CustomMartingaleStudio && typeof window.CustomMartingaleStudio.hydrateFromServer === 'function') {
        try { await window.CustomMartingaleStudio.hydrateFromServer(); } catch (_) {}
      }
      if (window.AppMigrationManager) {
        try {
          window.AppMigrationManager.runAllMigrations();
          window.AppMigrationManager.renderSettingsCard();
        } catch (_) {}
      }
    },

    writeLocalScopedCache() {
      const st = window.state;
      if (!st) return;
      try {
        localStorage.setItem(this.getScopedStorageKey(), JSON.stringify({
          schemaVersion: 1,
          appVersion: '1.0.0',
          strategies: st.strategies,
          activeId: st.activeStrategy?.id || null,
          mode: st.mode || 'simulado',
          logs: st.logs,
          runtimeRisk: st.runtimeRisk,
          trash: st.trash,
          virtualInitial: st.virtualInitial,
          virtualPayout: st.virtualPayout,
          realSessionProfit: st.realSessionProfit || 0,
          kaizenGales: Array.isArray(st.kaizenGales) ? st.kaizenGales : [],
          kaizenPrefs: st.kaizenPrefs || null,
          activeMarketFamily: st.activeMarketFamily || 'digits',
          accumulators: window.AccumulatorsEngine && typeof window.AccumulatorsEngine.exportWorkspace === 'function'
            ? window.AccumulatorsEngine.exportWorkspace()
            : (st.accumulatorsData || null),
          turbos: window.TurbosEngine && typeof window.TurbosEngine.exportWorkspace === 'function'
            ? window.TurbosEngine.exportWorkspace()
            : (st.turbosData || null),
          riseFall: window.RiseFallEngine && typeof window.RiseFallEngine.exportWorkspace === 'function'
            ? window.RiseFallEngine.exportWorkspace()
            : (st.riseFallData || null),
          sinais: window.SinaisEngine ? window.SinaisEngine.exportState() : (st.sinais || null),
          multiReal: window.MultiRealEngine ? window.MultiRealEngine.exportState() : (st.multiReal || null)
        }));
      } catch (_) {}
    },

    scheduleWorkspaceSync(immediate = false) {
      if (!this.authenticated || (this.subjectType !== 'user' && this.subjectType !== 'admin')) return;
      if (this.workspaceSyncTimer) clearTimeout(this.workspaceSyncTimer);
      const delay = immediate ? 40 : 750;
      this.workspaceSyncTimer = setTimeout(() => this.pushWorkspaceToServer(), delay);
    },

    async pushWorkspaceToServer() {
      if (!this.authenticated || (this.subjectType !== 'user' && this.subjectType !== 'admin')) return;
      const st = window.state;
      if (!st) return;

      const soundCfg = window.TradeSoundEngine?.getSettings ? window.TradeSoundEngine.getSettings() : (st.soundSettings || null);
      const multiRealExport = window.MultiRealEngine?.exportState ? window.MultiRealEngine.exportState() : (st.multiReal || null);
      const clientUpdatedAt = Date.now();
      const payload = {
        strategies: Array.isArray(st.strategies) ? st.strategies : [],
        activeStrategyId: st.activeStrategy?.id || null,
        trash: Array.isArray(st.trash) ? st.trash : [],
        logs: Array.isArray(st.logs) ? st.logs.slice(0, 300) : [],
        settings: typeof window.getSettings === 'function' ? window.getSettings() : {},
        runtimeRisk: st.runtimeRisk || null,
        sinais: window.SinaisEngine ? window.SinaisEngine.exportState() : (st.sinais || null),
        multiReal: multiRealExport,
        aiHistory: Array.isArray(st.aiHistory) ? st.aiHistory : [],
        backtestResults: Array.isArray(st.btResults) ? st.btResults : [],
        tradeHistory: Array.isArray(st.trades) ? st.trades.slice(0, 200) : [],
        hybridHistory: Array.isArray(st.hybridTrades) ? st.hybridTrades.slice(0, 100) : [],
        aiChatHistory: window.DerivAiPro && Array.isArray(window.DerivAiPro.chatHistory) ? window.DerivAiPro.chatHistory : [],
        preferences: {
          theme: document.documentElement.getAttribute('data-theme') || 'neon-green',
          virtualInitial: st.virtualInitial ?? 100,
          virtualPayout: st.virtualPayout ?? 95,
          realSessionProfit: st.realSessionProfit || 0,
          kaizenGales: Array.isArray(st.kaizenGales) ? st.kaizenGales : [],
          kaizenPrefs: st.kaizenPrefs || null,
          activeMarketFamily: st.activeMarketFamily || 'digits',
          soundSettings: soundCfg,
          multiReal: multiRealExport,
          clientUpdatedAt,
          accumulators: window.AccumulatorsEngine && typeof window.AccumulatorsEngine.exportWorkspace === 'function'
            ? window.AccumulatorsEngine.exportWorkspace()
            : (st.accumulatorsData || null),
          turbos: window.TurbosEngine && typeof window.TurbosEngine.exportWorkspace === 'function'
            ? window.TurbosEngine.exportWorkspace()
            : (st.turbosData || null),
          riseFall: window.RiseFallEngine && typeof window.RiseFallEngine.exportWorkspace === 'function'
            ? window.RiseFallEngine.exportWorkspace()
            : (st.riseFallData || null)
        }
      };

      const hashPayload = {
        ...payload,
        preferences: { ...payload.preferences, clientUpdatedAt: 0 }
      };
      const hash = JSON.stringify(hashPayload);
      if (hash === this.lastSyncedPayloadHash) return;
      this.lastSyncedPayloadHash = hash;

      try {
        const wsUrl = this.subjectType === 'admin' ? '/api/admin/workspace' : '/api/user/workspace';
        await apiJson(wsUrl, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
      } catch (err) {
        console.warn('[Workspace Sync Warning]:', err.message);
      }

      if (this.subjectType === 'user' && window.FirebaseSync?.isReady?.()) {
        window.FirebaseSync.saveCloudWorkspace({ ...payload, clientUpdatedAt }).catch(() => {});
        if (soundCfg) {
          window.FirebaseSync.saveSoundSettings(soundCfg).catch(() => {});
        }
      }
    },

    async loadEncryptedDerivCredentials() {
      if (!this.isApiAllowed()) return;
      try {
        const url = this.subjectType === 'admin' ? '/api/admin/deriv-credentials' : '/api/user/deriv-credentials';
        const res = await apiJson(url, { method: 'GET' });
        const input = document.getElementById('apiToken');
        if (res.hasCredentials && res.pat && input) {
          input.value = res.pat;
          if (window.state?.auth && res.accountType) {
            window.state.auth.accountType = res.accountType;
          }
          if (typeof window.connectAccount === 'function' && (!window.state?.auth || window.state.auth.status !== 'connected')) {
            setTimeout(() => {
              try { window.connectAccount(res.pat); } catch (_) {}
            }, 350);
          }
        }
      } catch (_) {}
    },

    async saveDerivCredentialsToServer({ pat, accountType, accountId, connected }) {
      if (this.subjectType !== 'user' && this.subjectType !== 'admin') return;
      try {
        const url = this.subjectType === 'admin' ? '/api/admin/deriv-credentials' : '/api/user/deriv-credentials';
        await apiJson(url, {
          method: 'PUT',
          body: JSON.stringify({ pat, accountType, accountId, connected: connected !== false })
        });
      } catch (err) {
        console.warn('[Deriv Cred Save Error]:', err.message);
      }
    },

    async notifyDerivDisconnect() {
      if (this.subjectType !== 'user') return;
      try {
        await apiJson('/api/user/deriv-disconnect', { method: 'POST', body: '{}' });
      } catch (_) {}
    },

    async deleteDerivCredentialsFromServer() {
      if (this.subjectType !== 'user' && this.subjectType !== 'admin') return;
      try {
        const url = this.subjectType === 'admin' ? '/api/admin/deriv-credentials' : '/api/user/deriv-credentials';
        await apiJson(url, { method: 'DELETE' });
      } catch (_) {}
    },

    applyAgeRestrictionsUI() {
      const allowed = this.isApiAllowed();
      const underageNotice = document.getElementById('underageApiRestrictionNotice');
      const apiInput = document.getElementById('apiToken');
      const connectBtn = document.getElementById('connectBtn');
      const modeRealBtn = document.getElementById('modeRealBtn');
      const cardModeRealBtn = document.getElementById('cardModeRealBtn');
      const accSelect = document.getElementById('accountTypeSelect');

      if (underageNotice) {
        underageNotice.style.display = allowed ? 'none' : 'block';
      }
      if (!allowed) {
        if (apiInput) { apiInput.value = ''; apiInput.disabled = true; }
        if (connectBtn) { connectBtn.disabled = true; connectBtn.title = 'Bloqueado para menores de 18 anos'; }
        if (modeRealBtn) { modeRealBtn.disabled = true; modeRealBtn.style.opacity = '0.45'; }
        if (cardModeRealBtn) { cardModeRealBtn.disabled = true; cardModeRealBtn.style.opacity = '0.45'; }
        if (accSelect) { accSelect.disabled = true; }
        if (window.state && window.state.mode === 'real' && typeof window.setOperationalMode === 'function') {
          window.setOperationalMode('simulado');
        }
      } else {
        if (apiInput) apiInput.disabled = false;
        if (connectBtn) connectBtn.disabled = false;
      }
    },

    renderSidebarAccountCard() {
      const box = document.getElementById('sidebarUserBox');
      if (!box) return;
      if (!this.authenticated) {
        box.innerHTML = '';
        return;
      }

      const activeFamily = (window.state?.activeMarketFamily === 'accumulators' || window.state?.activeMarketFamily === 'turbos')
        ? window.state.activeMarketFamily
        : 'digits';
      const marketSwitcherHtml = `
        <div class="side-market-switcher" style="margin:6px 0 8px;padding:6px;border-radius:9px;background:#071013;border:1px solid #163036">
          <div style="font-size:9.5px;font-weight:800;letter-spacing:.06em;color:#7fb5aa;text-transform:uppercase;margin-bottom:5px">Mercado Ativo</div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">
            <button type="button" class="btn small ${activeFamily === 'digits' ? 'primary' : 'ghost'}" data-acct-market="digits" style="padding:5px 3px;font-size:9.5px;font-weight:800" onclick="window.selectAccountMarketFamily&&window.selectAccountMarketFamily('digits')">🎲 DIGITS</button>
            <button type="button" class="btn small ${activeFamily === 'accumulators' ? 'primary' : 'ghost'}" data-acct-market="accumulators" style="padding:5px 3px;font-size:9.5px;font-weight:800" onclick="window.selectAccountMarketFamily&&window.selectAccountMarketFamily('accumulators')">💎 ACCU</button>
            <button type="button" class="btn small ${activeFamily === 'turbos' ? 'primary' : 'ghost'}" data-acct-market="turbos" style="padding:5px 3px;font-size:9.5px;font-weight:800" onclick="window.selectAccountMarketFamily&&window.selectAccountMarketFamily('turbos')">⚡ TURBO</button>
          </div>
        </div>
      `;

      if (this.subjectType === 'admin') {
        box.innerHTML = `
          <div class="side-user-card">
            <div class="side-user-name">🛡 Administrador</div>
            <div class="side-user-email">Modo de inspeção da plataforma</div>
            ${marketSwitcherHtml}
            <div class="side-user-actions">
              <button type="button" class="btn small primary" style="width:100%" onclick="AuthSystem.enterAdminConsole()">⚙ Painel ADM</button>
              <button type="button" class="btn small danger" style="width:100%" onclick="AuthSystem.logout()">🚪 Terminar Sessão</button>
            </div>
          </div>
        `;
        return;
      }

      const u = this.user;
      const limitNum = u?.aiStrategyLimit ?? this.quota?.limit ?? 2;
      const tierBadge = u?.aiAccessTier === 'unlimited'
        ? '<span class="tag" style="background:#0c3125;color:#00f5a0;font-size:10px">✨ IA Ilimitada</span>'
        : `<span class="tag" style="background:#24153d;color:#d8b4fe;font-size:10px">IA ${u?.aiStrategiesCount || 0}/${limitNum}</span>`;
      const ageTag = u?.isUnderage
        ? '<span class="tag" style="background:#33181e;color:#ff9aaa;font-size:10px">🔒 Simulação (&lt;18)</span>'
        : '';

      box.innerHTML = `
        <div class="side-user-card">
          <div class="side-user-name">${esc(u?.name || 'Utilizador')}</div>
          <div class="side-user-email" title="${esc(u?.email || '')}">${esc(u?.email || '')}</div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin:6px 0 6px">
            ${tierBadge}
            ${ageTag}
          </div>
          ${marketSwitcherHtml}
          <button type="button" class="btn small danger" style="width:100%" onclick="AuthSystem.logout()">🚪 Terminar Sessão</button>
        </div>
      `;
    },

    async refreshQuota() {
      if (!this.authenticated) return this.quota;
      try {
        const res = await apiJson('/api/ai/quota', { method: 'GET' });
        this.quota = res.quota;
        if (this.user && this.quota) {
          this.user.aiAccessTier = this.quota.unlimited ? 'unlimited' : (this.quota.tier || 'normal');
          this.user.aiStrategiesCount = this.quota.used;
          if (this.quota.limit !== null && this.quota.limit !== undefined) {
            this.user.aiStrategyLimit = this.quota.limit;
          }
        }
        this.renderSidebarAccountCard();
        this.updateAiQuotaUI();
        return this.quota;
      } catch (_) {
        return this.quota;
      }
    },

    setQuota(q) {
      if (!q) return;
      this.quota = q;
      if (this.user) {
        this.user.aiAccessTier = q.unlimited ? 'unlimited' : (q.tier || 'normal');
        this.user.aiStrategiesCount = q.used;
        if (q.limit !== null && q.limit !== undefined) {
          this.user.aiStrategyLimit = q.limit;
        }
      }
      this.renderSidebarAccountCard();
      this.updateAiQuotaUI();
    },

    updateAiQuotaUI() {
      const badge = document.getElementById('aiQuotaBadge');
      const banner = document.getElementById('aiQuotaLimitNotice');
      const settingsTierEl = document.getElementById('settingsAiTierInfo');
      const q = this.quota;
      if (!q) return;

      if (badge) {
        if (q.unlimited) {
          badge.innerHTML = '✨ Acesso IA Ilimitado Ativo';
          badge.style.background = '#092b21';
          badge.style.color = '#00f5a0';
          badge.style.borderColor = '#166e50';
        } else {
          const label = q.tier === 'custom' ? 'Limite IA' : 'Plano Gratuito';
          badge.innerHTML = `${label}: ${q.used}/${q.limit} estratégias criadas`;
          badge.style.background = q.canGenerate ? '#1e1b4b' : '#35121b';
          badge.style.color = q.canGenerate ? '#e9d5ff' : '#ff9aaa';
          badge.style.borderColor = q.canGenerate ? '#7c3aed' : '#7f1d1d';
        }
      }

      if (banner) {
        if (!q.unlimited && !q.canGenerate) {
          banner.style.display = 'flex';
          banner.innerHTML = `
            <div style="flex:1;min-width:220px">
              <b style="color:#ffd166">⚠ Limite de ${q.limit} estratégias por IA atingido (${q.used}/${q.limit})</b>
              <div style="font-size:12px;color:#e2e8f0;margin-top:3px">Já utilizaste o teu limite de ${q.limit} criações de estratégia. Podes continuar a tirar dúvidas normalmente no chat Kaizén ou solicitar aumento de limite / acesso ilimitado junto da administração.</div>
            </div>
            <button type="button" class="btn primary small" onclick="AuthSystem.openUnlimitedRequestFromAi()">✨ SOLICITAR AUMENTO / ILIMITADO</button>
          `;
        } else {
          banner.style.display = 'none';
          banner.innerHTML = '';
        }
      }

      if (settingsTierEl) {
        settingsTierEl.innerHTML = q.unlimited
          ? `<span class="tag" style="background:#0c3125;color:#00f5a0">✨ ACESSO ILIMITADO ATIVO</span>`
          : `<span class="tag" style="background:#24153d;color:#d8b4fe">${q.tier === 'custom' ? 'LIMITE PERSONALIZADO' : 'PLANO GRATUITO'} · ${q.used}/${q.limit} estratégias utilizadas</span>`;
      }

      const blocked = !q.unlimited && !q.canGenerate;
      const createBtn = document.getElementById('aiCreateBtn');
      const promptEl = document.getElementById('aiPromptInput');
      if (createBtn) {
        createBtn.disabled = blocked;
        createBtn.style.opacity = blocked ? '0.5' : '1';
        createBtn.title = blocked ? 'Cota de criação de estratégias IA atingida' : '';
      }
      if (promptEl) {
        promptEl.disabled = blocked;
        if (blocked) {
          promptEl.placeholder = `Cota de criação IA atingida (${q.used}/${q.limit}). O chat "Perguntar ao Kaizén" continua disponível para dúvidas.`;
        }
      }
      const accuBtn = document.querySelector('#accuPane-kaizen button[onclick*="generateStrategyWithAi"]');
      if (accuBtn) {
        accuBtn.disabled = blocked;
        accuBtn.title = blocked ? 'Cota de criação IA atingida' : '';
      }
      const turboBtn = document.getElementById('turboAiGenerateBtn');
      if (turboBtn && !window.TurbosEngine?.aiGenerating) {
        turboBtn.disabled = blocked;
        turboBtn.title = blocked ? 'Cota de criação IA atingida' : '';
      }
    },

    openUnlimitedRequestFromAi() {
      if (typeof window.go === 'function') window.go('settings');
      const box = document.getElementById('settingsSupportSection');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const txt = document.getElementById('unlimitedReqMessageInput');
      if (txt) txt.focus();
    },

    async submitUnlimitedRequest() {
      const msgEl = document.getElementById('unlimitedReqMessageInput');
      const smsCb = document.getElementById('supportSendSmsCheckbox');
      const btn = document.getElementById('btnRequestUnlimited');
      const message = String(msgEl?.value || '').trim();
      const sendSms = Boolean(smsCb?.checked);
      if (btn) btn.disabled = true;

      try {
        const res = await apiJson('/api/user/requests', {
          method: 'POST',
          body: JSON.stringify({
            type: 'unlimited_request',
            subject: 'Pedido de Acesso Ilimitado IA',
            message,
            sendSms
          })
        });
        if (msgEl) msgEl.value = '';
        if (typeof window.toast === 'function') {
          window.toast(res.smsMessage || 'Pedido de acesso ilimitado enviado para a administração.');
        }
        await this.refreshUserRequestsUI();
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + (err.message || 'Erro ao enviar pedido.'));
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    async submitSupportMessage() {
      const subjEl = document.getElementById('supportSubjectInput');
      const msgEl = document.getElementById('supportMessageInput');
      const smsCb = document.getElementById('supportSendSmsCheckbox');
      const btn = document.getElementById('btnSendSupportMsg');
      const subject = String(subjEl?.value || '').trim();
      const message = String(msgEl?.value || '').trim();
      const sendSms = Boolean(smsCb?.checked);

      if (message.length < 3) {
        if (typeof window.toast === 'function') window.toast('Escreva a sua mensagem antes de enviar.');
        return;
      }
      if (btn) btn.disabled = true;

      try {
        const res = await apiJson('/api/user/requests', {
          method: 'POST',
          body: JSON.stringify({
            type: sendSms ? 'sms_request' : 'message',
            subject: subject || 'Mensagem à Administração',
            message,
            sendSms
          })
        });
        if (subjEl) subjEl.value = '';
        if (msgEl) msgEl.value = '';
        if (typeof window.toast === 'function') {
          window.toast(res.smsMessage || 'Mensagem enviada para a administração.');
        }
        await this.refreshUserRequestsUI();
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + (err.message || 'Erro ao enviar mensagem.'));
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    async refreshUserRequestsUI() {
      if (this.subjectType !== 'user') return;
      const listEl = document.getElementById('userSupportRequestsList');
      const smsNoteEl = document.getElementById('supportSmsCapabilityNote');
      if (!listEl) return;

      try {
        const res = await apiJson('/api/user/requests', { method: 'GET' });
        this.capabilities.smsConfigured = Boolean(res.smsConfigured);

        if (smsNoteEl) {
          smsNoteEl.innerHTML = res.smsConfigured
            ? '<span style="color:#00f5a0">✓ Fornecedor SMS (Twilio) ativo: mensagens marcadas também notificam o administrador por SMS.</span>'
            : '<span style="color:#ffd166">ℹ Fornecedor SMS externo (Twilio) não configurado: a notificação fica guardada na caixa de entrada da administração e não será simulada como SMS enviado.</span>';
        }

        const rows = res.requests || [];
        if (!rows.length) {
          listEl.innerHTML = '<div class="notice">Ainda não enviou pedidos ou mensagens para a administração.</div>';
          return;
        }

        listEl.innerHTML = rows.map(r => {
          const statusCls = r.status === 'Aprovado' ? 'ok' : (r.status === 'Recusado' ? 'err' : (r.status === 'Respondido' ? 'ok' : 'warn'));
          const smsBadge = r.sms_requested
            ? `<span class="badge off" style="margin-left:6px">SMS: ${r.sms_status === 'sent' ? 'Enviado' : (r.sms_status === 'not_configured' ? 'Não configurado' : esc(r.sms_status))}</span>`
            : '';
          return `
            <div class="rule" style="margin-bottom:8px">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <div>
                  <b>${esc(r.subject || (r.type === 'unlimited_request' ? 'Pedido Acesso Ilimitado' : 'Mensagem'))}</b>
                  ${smsBadge}
                </div>
                <span class="tag ${statusCls}">${esc(r.status)}</span>
              </div>
              <div style="font-size:12px;color:#cbd5e1;margin-top:6px;white-space:pre-line">${esc(r.message)}</div>
              ${r.admin_reply ? `
                <div style="margin-top:8px;padding:8px 10px;border-left:3px solid var(--green);background:#071412;border-radius:6px;font-size:12px">
                  <b style="color:var(--green)">Resposta da Administração:</b>
                  <div style="margin-top:3px;color:#e8fff6">${esc(r.admin_reply)}</div>
                </div>
              ` : ''}
              <div style="font-size:10px;color:#64748b;margin-top:6px">Enviado em ${fmtDate(r.created_at)}</div>
            </div>
          `;
        }).join('');
      } catch (_) {}
    },

    async logout() {
      try {
        if (this.subjectType === 'user' || this.subjectType === 'admin') {
          await this.pushWorkspaceToServer();
        }
      } catch (_) {}

      // Encerrar WebSockets ativos sem apagar conta nem histórico
      if (window.state) {
        if (window.state.running && typeof window.stopBot === 'function') {
          try { window.stopBot('Sessão encerrada pelo utilizador'); } catch (_) {}
        }
        if (window.HybridStrategyEngine && window.HybridStrategyEngine.running) {
          try { window.HybridStrategyEngine.stop(); } catch (_) {}
        }
        if (window.MultiRealEngine && typeof window.MultiRealEngine.stopAll === 'function') {
          try { window.MultiRealEngine.stopAll('Sessão encerrada'); } catch (_) {}
        }
        if (window.DerivScanner && typeof window.DerivScanner.cancelAll === 'function') {
          try { window.DerivScanner.cancelAll(); } catch (_) {}
        }
        if (window.KaizenEngine && typeof window.KaizenEngine.onUserLogout === 'function') {
          try { window.KaizenEngine.onUserLogout(); } catch (_) {}
        }
        if (window.MobileRadialMenu && typeof window.MobileRadialMenu.close === 'function') {
          try { window.MobileRadialMenu.close({ force: true }); } catch (_) {}
        }
        if (window.CustomMartingaleStudio && typeof window.CustomMartingaleStudio.resetInMemory === 'function') {
          try { window.CustomMartingaleStudio.resetInMemory(); } catch (_) {}
        }
        this.resetInMemoryDerivConnection();
      }

      try {
        await apiJson('/api/auth/logout', { method: 'POST', body: '{}' });
      } catch (_) {}
      if (window.FirebaseGoogleAuth?.signOut) {
        try { await window.FirebaseGoogleAuth.signOut(); } catch (_) {}
      }

      clearClientSessionToken();
      this.authenticated = false;
      this.subjectType = null;
      this.authProvider = null;
      this.user = null;
      this.quota = null;
      this.adminPreviewNormalMode = false;
      if (window.DerivAiPro?.updateAdminReportVisibility) window.DerivAiPro.updateAdminReportVisibility();
      this.showAuthGate('user');
    },

    async syncGlobalRobotsCatalog(opts = {}) {
      if (!this.authenticated) return;
      try {
        if (typeof window.ensureBuiltInStrategies === 'function') {
          window.ensureBuiltInStrategies();
        }
        const st = window.state;
        const builtins = (st?.strategies || []).filter(s => String(s?.id || '').startsWith('builtin-') || s?.id === 'demo-frio8');
        if (builtins.length) {
          await apiJson('/api/robots/sync-defaults', {
            method: 'POST',
            body: JSON.stringify({ robots: builtins })
          }).catch(() => {});
        }
        const res = await apiJson('/api/robots/catalog', { method: 'GET' });
        const list = Array.isArray(res.robots) ? res.robots : [];
        const statusById = {};
        for (const r of list) {
          statusById[r.id] = r.status === 'locked' ? 'locked' : 'unlocked';
          if (r.strategy && st && Array.isArray(st.strategies)) {
            const idx = st.strategies.findIndex(x => x.id === r.id);
            const rawMerged = {
              ...r.strategy,
              id: r.id,
              name: r.name || r.strategy.name,
              isGlobalCatalog: true,
              globalStatus: statusById[r.id]
            };
            const mergedStrat = (typeof window.sanitizeStrategyNoInternalMartingale === 'function')
              ? window.sanitizeStrategyNoInternalMartingale(rawMerged)
              : rawMerged;
            if (idx === -1) {
              st.strategies.push(mergedStrat);
            } else if (r.source === 'admin' || !st.strategies[idx].deleted) {
              const combined = { ...st.strategies[idx], ...mergedStrat };
              st.strategies[idx] = (typeof window.sanitizeStrategyNoInternalMartingale === 'function')
                ? window.sanitizeStrategyNoInternalMartingale(combined)
                : combined;
            }
          }
        }
        window.GlobalRobotsCatalog = { list, statusById };

        if (st && st.activeStrategy && typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(st.activeStrategy)) {
          const fallback = st.strategies.find(x => !window.isStrategyLockedForUser(x) && (!window.isHybridStrategy || !window.isHybridStrategy(x)));
          if (fallback) st.activeStrategy = fallback;
        }

        if (!opts.silent) {
          if (typeof window.renderSaved === 'function') window.renderSaved();
          if (typeof window.updateStrategyUI === 'function') window.updateStrategyUI();
          if (window.HybridStrategyEngine?.syncStrategies) window.HybridStrategyEngine.syncStrategies();
          if (window.SinaisEngine?.renderAll) window.SinaisEngine.renderAll();
          if (window.MultiRealEngine?.renderAll) window.MultiRealEngine.renderAll();
        }
      } catch (err) {
        console.warn('[GlobalRobotsCatalog sync warning]:', err.message);
      }
    },

    // =========================================================================
    // PAINEL ADMINISTRATIVO (11 SECÇÕES)
    // =========================================================================

    enterAdminConsole() {
      this.hideAllShells();
      this.adminPreviewNormalMode = false;
      const adm = document.getElementById('adminConsoleScreen');
      if (adm) adm.style.display = 'flex';
      if (window.DerivAiPro?.updateAdminReportVisibility) window.DerivAiPro.updateAdminReportVisibility();
      this.switchAdminTab(this.adminActiveTab || 'overview');
    },

    async openNormalPlatformFromAdmin() {
      if (this.subjectType !== 'admin') return;
      this.hideAllShells();
      this.adminPreviewNormalMode = true;
      const app = document.getElementById('appShell');
      const admBanner = document.getElementById('adminReturnBanner');
      if (app) app.style.display = '';
      if (admBanner) admBanner.style.display = 'flex';
      await this.hydrateWorkspaceFromServer(null);
      await this.syncGlobalRobotsCatalog();
      await this.loadEncryptedDerivCredentials();
      this.renderSidebarAccountCard();
      this.updateAiQuotaUI();
      if (window.DerivAiPro?.updateAdminReportVisibility) window.DerivAiPro.updateAdminReportVisibility();
      if (typeof window.go === 'function') window.go('dashboard');
      if (window.MobileRadialMenu && typeof window.MobileRadialMenu.syncVisibility === 'function') {
        window.MobileRadialMenu.syncVisibility();
      }
    },

    async switchAdminTab(tab) {
      this.adminActiveTab = tab;
      document.querySelectorAll('.adm-nav-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.admTab === tab);
      });
      const titles = {
        overview: 'Visão Geral da Plataforma',
        users: 'Gestão de Utilizadores',
        unlimited: 'Pedidos de Acesso Ilimitado',
        inbox: 'Caixa de Entrada Administrativa',
        messages: 'Mensagens e Recomendações',
        bans: 'Banimentos e Suspensões',
        blockedEmails: 'Lista de E-mails Não Permitidos',
        audit: 'Registos de Segurança e Auditoria',
        aiStats: 'Estatísticas de Utilização da IA',
        robots: 'Gerenciamento de Robôs e Publicação',
        strategiesRegistry: 'Registo Central de Estratégias de Utilizadores',
        settings: 'Configurações Administrativas'
      };
      const titleEl = document.getElementById('adminPageTitle');
      if (titleEl) titleEl.textContent = titles[tab] || 'Painel Administrativo';

      await this.loadAdminTabData(tab);
    },

    async loadAdminTabData(tab) {
      const container = document.getElementById('adminContentBody');
      if (!container) return;
      container.innerHTML = '<div class="notice">⏳ A carregar dados administrativos...</div>';

      try {
        // Atualiza badge da caixa de entrada em paralelo
        this.refreshAdminInboxBadge();

        if (tab === 'overview') {
          const data = await apiJson('/api/admin/overview', { method: 'GET' });
          this.renderAdminOverview(container, data.overview, data.recentAudits || []);
        } else if (tab === 'users') {
          const q = document.getElementById('admUserSearchInput')?.value || '';
          const status = document.getElementById('admUserStatusFilter')?.value || 'all';
          const data = await apiJson(`/api/admin/users?q=${encodeURIComponent(q)}&status=${encodeURIComponent(status)}`, { method: 'GET' });
          this.cachedAdminUsers = data.users || [];
          this.renderAdminUsers(container, this.cachedAdminUsers, q, status);
        } else if (tab === 'unlimited') {
          const data = await apiJson('/api/admin/requests?type=unlimited_request', { method: 'GET' });
          this.cachedAdminRequests = data.requests || [];
          this.renderAdminUnlimitedQueue(container, this.cachedAdminRequests);
        } else if (tab === 'inbox') {
          const data = await apiJson('/api/admin/requests', { method: 'GET' });
          this.cachedAdminRequests = data.requests || [];
          this.renderAdminInbox(container, this.cachedAdminRequests, false);
        } else if (tab === 'messages') {
          const data = await apiJson('/api/admin/requests', { method: 'GET' });
          const msgs = (data.requests || []).filter(r => r.type !== 'unlimited_request');
          this.cachedAdminRequests = data.requests || [];
          this.renderAdminInbox(container, msgs, true);
        } else if (tab === 'bans') {
          const data = await apiJson('/api/admin/bans', { method: 'GET' });
          this.renderAdminBans(container, data.bans || []);
        } else if (tab === 'blockedEmails') {
          const data = await apiJson('/api/admin/blocked-emails', { method: 'GET' });
          this.renderAdminBlockedEmails(container, data.blockedEmails || []);
        } else if (tab === 'audit') {
          const data = await apiJson('/api/admin/audit-logs', { method: 'GET' });
          this.renderAdminAuditLogs(container, data.logs || []);
        } else if (tab === 'aiStats') {
          const data = await apiJson('/api/admin/ai-stats', { method: 'GET' });
          this.renderAdminAiStats(container, data);
        } else if (tab === 'robots') {
          await this.syncGlobalRobotsCatalog({ silent: true });
          const data = await apiJson('/api/admin/robots', { method: 'GET' });
          this.renderAdminRobots(container, data.robots || []);
        } else if (tab === 'strategiesRegistry') {
          const q = document.getElementById('admStratSearchInput')?.value || '';
          const origin = document.getElementById('admStratOriginFilter')?.value || 'all';
          const target = document.getElementById('admStratTargetFilter')?.value || 'all';
          const status = document.getElementById('admStratStatusFilter')?.value || 'all';
          const qs = new URLSearchParams({ q, origin, target, status }).toString();
          const data = await apiJson(`/api/admin/strategies?${qs}`, { method: 'GET' });
          this.cachedAdminStrategies = data.strategies || [];
          this.renderAdminStrategiesRegistry(container, this.cachedAdminStrategies, { q, origin, target, status });
        } else if (tab === 'settings') {
          const data = await apiJson('/api/admin/settings', { method: 'GET' });
          this.renderAdminSettings(container, data.settings || {});
        }
      } catch (err) {
        if (err.status === 401 || err.status === 403) {
          this.showAuthGate('admin');
          this.setAdminLoginFeedback('Sessão administrativa expirada. Autentique-se novamente.', 'error');
          return;
        }
        container.innerHTML = `<div class="notice warn">❌ Erro ao carregar secção: ${esc(err.message)}</div>`;
      }
    },

    async refreshAdminInboxBadge() {
      try {
        const data = await apiJson('/api/admin/overview', { method: 'GET' });
        const pending = Number(data.overview?.pendingRequests || 0);
        this.adminInboxBadge = pending;
        const badge = document.getElementById('admInboxUnreadBadge');
        if (badge) {
          badge.style.display = pending > 0 ? 'inline-block' : 'none';
          badge.textContent = String(pending);
        }
      } catch (_) {}
    },

    renderAdminOverview(container, ov, audits) {
      container.innerHTML = `
        <div class="adm-kpi-grid">
          <div class="card"><div class="label">Total de Contas</div><div class="value">${ov.totalAccounts}</div></div>
          <div class="card"><div class="label">Contas Ativas</div><div class="value profit">${ov.activeAccounts}</div></div>
          <div class="card"><div class="label">Bloqueadas / Banidas</div><div class="value loss">${ov.blockedAccounts}</div></div>
          <div class="card"><div class="label">Novos Registos (24h / 7d)</div><div class="value">${ov.newRegistrations24h} <small style="font-size:13px;color:var(--muted)">/ ${ov.newRegistrations7d}</small></div></div>
          <div class="card"><div class="label">Pedidos Pendentes</div><div class="value" style="color:var(--yellow)">${ov.pendingRequests}</div></div>
          <div class="card"><div class="label">Utilizadores Ilimitados</div><div class="value profit">${ov.unlimitedUsers}</div></div>
          <div class="card"><div class="label">Estratégias IA Geradas</div><div class="value" style="color:#c084fc">${ov.totalStrategiesGenerated}</div></div>
          <div class="card"><div class="label">Inativos &ge; 7 dias</div><div class="value">${ov.inactive7dUsers}</div></div>
        </div>

        ${ov.pendingRequests > 0 ? `
          <div class="notice warn" style="margin-top:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            <span>🔔 Existem <b>${ov.pendingRequests}</b> pedido(s)/mensagem(ns) por tratar na caixa de entrada (${ov.pendingUnlimited} de acesso ilimitado).</span>
            <button class="btn small primary" onclick="AuthSystem.switchAdminTab('inbox')">Abrir Caixa de Entrada</button>
          </div>
        ` : ''}

        <div class="card" style="margin-top:14px">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">Atividade Recente de Segurança</h3>
            <button class="btn small" onclick="AuthSystem.switchAdminTab('audit')">Ver Todos os Registos</button>
          </div>
          <div class="tablewrap">
            <table>
              <thead><tr><th>Data/Hora</th><th>Ação</th><th>Alvo</th><th>Detalhes</th><th>IP</th></tr></thead>
              <tbody>
                ${audits.length ? audits.map(a => `
                  <tr>
                    <td>${fmtDate(a.created_at)}</td>
                    <td><span class="tag">${esc(a.action)}</span></td>
                    <td>${esc(a.target_email || '—')}</td>
                    <td>${esc(a.details || '')}</td>
                    <td>${esc(a.ip || a.actor_ip || '—')}</td>
                  </tr>
                `).join('') : '<tr><td colspan="5">Sem registos de auditoria recentes.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminUsers(container, users, currentQ, currentStatus) {
      container.innerHTML = `
        <div class="card" style="margin-bottom:14px">
          <div class="row">
            <div class="field" style="flex:2">
              <label>Pesquisar por nome, e-mail, país ou estado</label>
              <input id="admUserSearchInput" value="${esc(currentQ)}" placeholder="Ex: joao@email.com, Angola, active..." onkeydown="if(event.key==='Enter')AuthSystem.loadAdminTabData('users')">
            </div>
            <div class="field">
              <label>Estado</label>
              <select id="admUserStatusFilter" onchange="AuthSystem.loadAdminTabData('users')">
                <option value="all" ${currentStatus === 'all' ? 'selected' : ''}>Todos</option>
                <option value="active" ${currentStatus === 'active' ? 'selected' : ''}>Ativo</option>
                <option value="pending_onboarding" ${currentStatus === 'pending_onboarding' ? 'selected' : ''}>Em Onboarding</option>
                <option value="banned" ${currentStatus === 'banned' ? 'selected' : ''}>Banido Temp.</option>
                <option value="permanently_blocked" ${currentStatus === 'permanently_blocked' ? 'selected' : ''}>Bloq. Permanente</option>
              </select>
            </div>
            <div style="align-self:flex-end">
              <button class="btn primary" onclick="AuthSystem.loadAdminTabData('users')">🔎 Filtrar</button>
            </div>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">Utilizadores Registados (${users.length})</h3>
            <button class="btn small" onclick="AuthSystem.loadAdminTabData('users')">↻ Atualizar</button>
          </div>
          <div class="tablewrap" style="max-height:580px">
            <table>
              <thead>
                <tr>
                  <th>Utilizador</th>
                  <th>Idade / País</th>
                  <th>Registo / Último Login</th>
                  <th>Estado</th>
                  <th>IA (Usadas / Plano)</th>
                  <th>API Deriv</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                ${users.length ? users.map(u => {
                  const isUnlim = u.aiAccessTier === 'unlimited';
                  const curLimit = Number(u.aiStrategyLimit ?? 2);
                  const isBanned = u.status === 'banned' || u.status === 'permanently_blocked' || Boolean(u.banInfo);
                  return `
                    <tr>
                      <td>
                        <b>${esc(u.name || '(Sem perfil)')}</b><br>
                        <small style="color:var(--muted)">${esc(u.email)}</small>
                      </td>
                      <td>
                        ${u.age !== null ? `${u.age} anos${u.isUnderage ? ' <span class="tag" style="background:#33181e;color:#ff9aaa">&lt;18</span>' : ''}` : '—'}<br>
                        <small style="color:var(--muted)">${esc(u.country || '—')}</small>
                      </td>
                      <td>
                        <small>Criado: ${fmtDate(u.createdAt)}</small><br>
                        <small style="color:var(--muted)">Login: ${fmtDate(u.lastLoginAt)}</small>
                      </td>
                      <td>
                        <span class="tag" style="background:${isBanned ? '#33151d' : '#102b23'};color:${isBanned ? '#ff8da1' : 'var(--green)'}">${esc(u.status)}</span>
                        ${u.banInfo ? `<div style="font-size:10px;color:#ff9aaa;margin-top:3px">${esc(u.banInfo.reason)}</div>` : ''}
                      </td>
                      <td>
                        <b>${u.aiStrategiesCount}</b> / <b>${isUnlim ? '∞' : curLimit}</b> ·
                        <span class="tag" style="background:${isUnlim ? '#0c3125' : '#24153d'};color:${isUnlim ? '#00f5a0' : '#d8b4fe'}">${isUnlim ? 'Ilimitado' : (u.aiAccessTier === 'custom' ? `Limite (${curLimit})` : `Normal (${curLimit})`)}</span>
                        <div style="display:flex;gap:4px;align-items:center;margin-top:5px">
                          <input id="admUserLimitInput_${esc(u.id)}" type="number" min="0" max="10000" step="1" value="${curLimit}" style="width:68px;padding:3px 6px;font-size:11px;background:#060c0f;border:1px solid #22383e;border-radius:6px;color:#e6f6f0" title="Definir limite exato de criação de estratégias IA">
                          <button type="button" class="btn small" style="padding:3px 7px;font-size:10px" onclick="AuthSystem.setUserAiLimit('${esc(u.id)}')">Aplicar Limite</button>
                        </div>
                      </td>
                      <td>
                        ${u.apiConnected ? '<span style="color:var(--green)">🟢 Ligada</span>' : (u.hasStoredApi ? '<span style="color:var(--yellow)">🔑 Guardada</span>' : '<span style="color:var(--muted)">⚪ Nenhuma</span>')}
                      </td>
                      <td>
                        <div style="display:flex;gap:5px;flex-wrap:wrap">
                          <button class="btn small ${isUnlim ? '' : 'primary'}" onclick="AuthSystem.toggleUserUnlimited('${esc(u.id)}', '${isUnlim ? 'normal' : 'unlimited'}')">
                            ${isUnlim ? 'Reverter Normal (2)' : '✨ Dar Ilimitado'}
                          </button>
                          ${isBanned
                            ? `<button class="btn small" style="border-color:var(--green);color:var(--green)" onclick="AuthSystem.unbanUser('${esc(u.id)}')">✓ Desbanir</button>`
                            : `<button class="btn small danger" onclick="AuthSystem.openBanModal('${esc(u.id)}')">⛔ Banir</button>`
                          }
                          <button class="btn small danger" onclick="AuthSystem.quickBlockEmail('${esc(u.email)}')">🚫 Bloq. E-mail</button>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('') : '<tr><td colspan="7">Nenhum utilizador encontrado.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminUnlimitedQueue(container, rows) {
      container.innerHTML = `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">Pedidos de Acesso Ilimitado à IA (${rows.length})</h3>
            <button class="btn small" onclick="AuthSystem.loadAdminTabData('unlimited')">↻ Atualizar</button>
          </div>
          ${rows.length ? rows.map(r => `
            <div class="rule" style="margin-bottom:10px">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
                <div>
                  <b>${esc(r.user_name || 'Utilizador')}</b> <small style="color:var(--muted)">(${esc(r.user_email)} · ${esc(r.user_country || '—')})</small>
                  <div style="font-size:12px;color:#e2e8f0;margin-top:6px">${esc(r.message)}</div>
                  <div style="font-size:10px;color:var(--muted);margin-top:4px">Recebido em ${fmtDate(r.created_at)}</div>
                </div>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <span class="tag">${esc(r.status)}</span>
                  ${r.status !== 'Aprovado' ? `<button class="btn small primary" onclick="AuthSystem.updateRequestStatus('${esc(r.id)}', 'Aprovado')">✓ Aprovar Ilimitado</button>` : ''}
                  ${r.status !== 'Recusado' ? `<button class="btn small danger" onclick="AuthSystem.updateRequestStatus('${esc(r.id)}', 'Recusado')">✕ Recusar</button>` : ''}
                  <button class="btn small" onclick="AuthSystem.openRequestDetailModal('${esc(r.id)}')">💬 Responder</button>
                </div>
              </div>
            </div>
          `).join('') : '<div class="notice">Nenhum pedido de acesso ilimitado registado.</div>'}
        </div>
      `;
    },

    renderAdminInbox(container, rows, messagesOnly) {
      container.innerHTML = `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">${messagesOnly ? 'Mensagens e Recomendações dos Utilizadores' : 'Caixa de Entrada Administrativa'} (${rows.length})</h3>
            <button class="btn small" onclick="AuthSystem.loadAdminTabData('${messagesOnly ? 'messages' : 'inbox'}')">↻ Atualizar</button>
          </div>
          <div class="tablewrap" style="max-height:580px">
            <table>
              <thead><tr><th>Data</th><th>Utilizador</th><th>Tipo</th><th>Mensagem</th><th>SMS</th><th>Estado</th><th>Ações</th></tr></thead>
              <tbody>
                ${rows.length ? rows.map(r => `
                  <tr>
                    <td>${fmtDate(r.created_at)}</td>
                    <td><b>${esc(r.user_name || '—')}</b><br><small style="color:var(--muted)">${esc(r.user_email)}</small></td>
                    <td><span class="tag">${r.type === 'unlimited_request' ? 'Acesso Ilimitado' : (r.type === 'sms_request' ? 'Msg + SMS' : 'Mensagem')}</span></td>
                    <td style="max-width:340px"><b>${esc(r.subject || '')}</b><br><small style="color:#cbd5e1">${esc(String(r.message || '').slice(0, 140))}</small></td>
                    <td>${r.sms_requested ? esc(r.sms_status) : '—'}</td>
                    <td><span class="tag">${esc(r.status)}</span></td>
                    <td>
                      <button class="btn small primary" onclick="AuthSystem.openRequestDetailModal('${esc(r.id)}')">Abrir / Responder</button>
                    </td>
                  </tr>
                `).join('') : '<tr><td colspan="7">Caixa de entrada vazia.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminBans(container, bans) {
      container.innerHTML = `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">Histórico e Gestão de Banimentos (${bans.length})</h3>
            <button class="btn small" onclick="AuthSystem.switchAdminTab('users')">+ Banir Utilizador na Lista</button>
          </div>
          <div class="tablewrap">
            <table>
              <thead><tr><th>E-mail / Utilizador</th><th>Tipo</th><th>Motivo</th><th>Início</th><th>Fim</th><th>Estado</th><th>Ação</th></tr></thead>
              <tbody>
                ${bans.length ? bans.map(b => `
                  <tr>
                    <td><b>${esc(b.user_name || '—')}</b><br><small style="color:var(--muted)">${esc(b.email)}</small></td>
                    <td>${b.permanent ? '<span class="tag" style="background:#3b121b;color:#ff8da1">Permanente</span>' : '<span class="tag" style="background:#2d220e;color:#ffd166">Temporário</span>'}</td>
                    <td>${esc(b.reason)}</td>
                    <td>${fmtDate(b.starts_at)}</td>
                    <td>${b.permanent ? 'Permanente' : fmtDate(b.ends_at)}</td>
                    <td>${b.active ? '<span style="color:var(--red);font-weight:700">ATIVO</span>' : '<span style="color:var(--muted)">Inativo/Expirado</span>'}</td>
                    <td>${b.active ? `<button class="btn small" onclick="AuthSystem.unbanUser('${esc(b.user_id)}')">✓ Levantar Ban</button>` : '—'}</td>
                  </tr>
                `).join('') : '<tr><td colspan="7">Nenhum banimento registado.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminBlockedEmails(container, list) {
      container.innerHTML = `
        <div class="card" style="margin-bottom:14px">
          <h3 style="margin-top:0">LISTA DE E-MAILS NÃO PERMITIDOS</h3>
          <div class="notice warn" style="margin-bottom:12px">Qualquer endereço adicionado aqui fica impedido de criar conta, solicitar código OTP ou iniciar sessão na plataforma.</div>
          <div class="row">
            <div class="field">
              <label>E-mail a bloquear</label>
              <input id="admBlockEmailInput" type="email" placeholder="utilizador@dominio.com">
            </div>
            <div class="field" style="flex:2">
              <label>Motivo do bloqueio</label>
              <input id="admBlockEmailReasonInput" placeholder="Ex: Abuso ou criação múltipla de contas gratuitas">
            </div>
            <div style="align-self:flex-end">
              <button class="btn danger" onclick="AuthSystem.addBlockedEmail()">🚫 Adicionar à Lista</button>
            </div>
          </div>
        </div>

        <div class="card">
          <h3 style="margin-top:0">E-mails Bloqueados (${list.length})</h3>
          <div class="tablewrap">
            <table>
              <thead><tr><th>E-mail</th><th>Motivo</th><th>Data do Bloqueio</th><th>Ação</th></tr></thead>
              <tbody>
                ${list.length ? list.map(item => `
                  <tr>
                    <td><b>${esc(item.email)}</b></td>
                    <td>${esc(item.reason)}</td>
                    <td>${fmtDate(item.created_at)}</td>
                    <td><button class="btn small" onclick="AuthSystem.removeBlockedEmail('${esc(item.id)}')">Remover</button></td>
                  </tr>
                `).join('') : '<tr><td colspan="4">Nenhum e-mail bloqueado.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminAuditLogs(container, logs) {
      container.innerHTML = `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">Registos de Segurança &amp; Auditoria (${logs.length})</h3>
            <button class="btn small" onclick="AuthSystem.loadAdminTabData('audit')">↻ Atualizar</button>
          </div>
          <div class="tablewrap" style="max-height:580px">
            <table>
              <thead><tr><th>Data/Hora</th><th>Evento</th><th>Utilizador Alvo</th><th>Detalhes</th><th>IP</th></tr></thead>
              <tbody>
                ${logs.length ? logs.map(l => `
                  <tr>
                    <td>${fmtDate(l.created_at)}</td>
                    <td><span class="tag">${esc(l.action)}</span></td>
                    <td>${esc(l.target_email || '—')}</td>
                    <td>${esc(l.details || '')}</td>
                    <td>${esc(l.ip || l.actor_ip || '—')}</td>
                  </tr>
                `).join('') : '<tr><td colspan="5">Sem registos.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminAiStats(container, data) {
      const s = data.summary || {};
      const logs = data.recentLogs || [];
      container.innerHTML = `
        <div class="adm-kpi-grid">
          <div class="card"><div class="label">Tentativas Totais</div><div class="value">${Number(s.totalAttempts || 0)}</div></div>
          <div class="card"><div class="label">Gerações com Sucesso</div><div class="value profit">${Number(s.totalSuccess || 0)}</div></div>
          <div class="card"><div class="label">Falhas Técnicas (Sem Consumo)</div><div class="value loss">${Number(s.totalFailed || 0)}</div></div>
          <div class="card"><div class="label">Cotas Consumidas</div><div class="value" style="color:#c084fc">${Number(s.quotaConsumed || 0)}</div></div>
        </div>

        <div class="card" style="margin-top:14px">
          <h3 style="margin-top:0">Últimas Gerações de Estratégias por IA</h3>
          <div class="tablewrap">
            <table>
              <thead><tr><th>Data</th><th>Utilizador</th><th>Estratégia</th><th>Destino</th><th>Modelo</th><th>Resultado</th></tr></thead>
              <tbody>
                ${logs.length ? logs.map(l => `
                  <tr>
                    <td>${fmtDate(l.created_at)}</td>
                    <td>${esc(l.user_name || l.user_email || '—')}</td>
                    <td>${esc(l.strategy_name || '—')}</td>
                    <td>${esc(l.target || 'dashboard')}</td>
                    <td>${esc(l.model || '—')}</td>
                    <td>${l.success ? '<span style="color:var(--green)">✓ Sucesso</span>' : `<span style="color:var(--red)">✕ Falha (${esc(l.error_msg || '')})</span>`}</td>
                  </tr>
                `).join('') : '<tr><td colspan="6">Ainda não existem registos de geração IA.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    renderAdminSettings(container, settings) {
      container.innerHTML = `
        <div class="card" style="margin-bottom:14px">
          <h3 style="margin-top:0">Estado das Integrações e Políticas do Sistema</h3>
          <div class="adm-kpi-grid">
            <div class="card"><div class="label">Limite Gratuito IA</div><div class="value">${settings.freeAiStrategyLimit || 2} estratégias</div></div>
            <div class="card"><div class="label">Limpeza API Deriv</div><div class="value">${settings.apiInactivityDays || 7} dias</div></div>
            <div class="card"><div class="label">E-mail OTP (SMTP/Resend)</div><div class="value" style="font-size:16px;color:${settings.emailProviderConfigured ? 'var(--green)' : 'var(--yellow)'}">${settings.emailProviderConfigured ? 'Configurado' : 'Não Configurado'}</div></div>
            <div class="card"><div class="label">SMS Externo (Twilio)</div><div class="value" style="font-size:16px;color:${settings.smsProviderConfigured ? 'var(--green)' : 'var(--yellow)'}">${settings.smsProviderConfigured ? 'Configurado' : 'Não Configurado'}</div></div>
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <h3 style="margin-top:0">Alterar Código de Acesso Administrativo</h3>
          <div class="notice" style="margin-bottom:10px">O código é validado exclusivamente no servidor e armazenado com hash criptográfico scrypt.</div>
          <div class="row">
            <div class="field">
              <label>Código Atual</label>
              <input id="admCurrentCodeInput" type="password" autocomplete="off">
            </div>
            <div class="field">
              <label>Novo Código (mín. 4 caracteres)</label>
              <input id="admNewCodeInput" type="password" autocomplete="off">
            </div>
            <div style="align-self:flex-end">
              <button class="btn primary" onclick="AuthSystem.rotateAdminCode()">🔐 Atualizar Código</button>
            </div>
          </div>
        </div>

        <div class="card">
          <h3 style="margin-top:0">Manutenção: Limpeza de Credenciais API Inativas (&ge; 7 Dias)</h3>
          <div class="notice" style="margin-bottom:10px">Remove apenas credenciais API da Deriv e sessões de contas sem início de sessão há 7 ou mais dias, preservando perfis, estratégias, SINAIS e histórico.</div>
          <button class="btn primary" onclick="AuthSystem.runManualApiCleanup()">🧹 Executar Limpeza de 7 Dias Agora</button>
        </div>
      `;
    },

    renderAdminRobots(container, robots) {
      const publicCount = robots.filter(r => r.isPublished).length;
      const privateCount = robots.filter(r => !r.isPublished).length;
      const lockedCount = robots.filter(r => r.status === 'locked').length;
      const adminAddedCount = robots.filter(r => r.source === 'admin').length;
      const localCatalog = (window.state?.strategies || []).filter(s => s && !s.deleted);

      container.innerHTML = `
        <div class="adm-kpi-grid" style="margin-bottom:14px">
          <div class="card"><div class="label">Públicos (Visíveis)</div><div class="value profit">${publicCount}</div></div>
          <div class="card"><div class="label">Privados (Só ADM)</div><div class="value" style="color:#38bdf8">${privateCount}</div></div>
          <div class="card"><div class="label">Fechados (🔑 Chave Premium)</div><div class="value" style="color:#ffd166">${lockedCount}</div></div>
          <div class="card"><div class="label">Criados pelo ADM</div><div class="value" style="color:#c084fc">${adminAddedCount}</div></div>
        </div>

        <div class="card" style="margin-bottom:14px;border-color:#1e3a4e">
          <h3 style="margin-top:0">➕ Criar / Guardar Robô Administrativo (Privado por Padrão)</h3>
          <div class="notice" style="margin-bottom:12px">
            Por segurança, todo robô criado pelo administrador nasce <b>PRIVADO (invisível aos utilizadores)</b>. Utilize o botão <b>Publicar</b> na tabela apenas quando quiser disponibilizá-lo no catálogo público.
          </div>
          <div class="row">
            <div class="field" style="flex:2">
              <label>Escolher Robô Base / Estratégia</label>
              <select id="admAddRobotFromCatalogSelect">
                ${localCatalog.length ? localCatalog.map(s => {
                  const typeTag = (window.isHybridStrategy && window.isHybridStrategy(s)) ? 'HÍBRIDA' : (s.type === 'js-ai' ? 'JS/IA' : 'DASHBOARD');
                  return `<option value="${esc(s.id)}">[${typeTag}] ${esc(s.name)}</option>`;
                }).join('') : '<option value="">Nenhuma estratégia local encontrada</option>'}
              </select>
            </div>
            <div class="field">
              <label>Visibilidade Inicial</label>
              <select id="admAddRobotVisibilitySelect">
                <option value="private" selected>🔒 Privado (Apenas ADM)</option>
                <option value="published">🌐 Público (Catálogo Utilizadores)</option>
              </select>
            </div>
            <div class="field">
              <label>Estado de Chave</label>
              <select id="admAddRobotStatusSelect">
                <option value="unlocked">🟢 Liberado</option>
                <option value="locked">🔑 Fechado (Chave Premium)</option>
              </select>
            </div>
            <div style="align-self:flex-end">
              <button type="button" class="btn primary" onclick="AuthSystem.adminPublishRobot()">➕ Guardar Robô</button>
            </div>
          </div>
          <details style="margin-top:10px">
            <summary style="cursor:pointer;color:#38bdf8;font-size:11px">Ou colar JSON de estratégia personalizada</summary>
            <textarea id="admAddRobotJsonInput" style="margin-top:6px;min-height:95px;font-family:monospace;font-size:11px" placeholder='{"name":"Meu Robô Pro","market":"1HZ100V","contract":{"type":"DIGITOVER","duration":1,"duration_unit":"t","barrier":1},"stake":0.35}'></textarea>
          </details>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px">
            <h3 style="margin:0">Todos os Robôs do Sistema (${robots.length})</h3>
            <button type="button" class="btn small" onclick="AuthSystem.loadAdminTabData('robots')">↻ Atualizar</button>
          </div>
          <div class="tablewrap" style="max-height:580px">
            <table>
              <thead>
                <tr>
                  <th>Robô &amp; Versão</th>
                  <th>Tipo / Contrato</th>
                  <th>Visibilidade</th>
                  <th>Acesso</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                ${robots.length ? robots.map(r => {
                  const isLocked = r.status === 'locked';
                  const isPub = Boolean(r.isPublished);
                  const ct = r.strategy?.contract || {};
                  const ctStr = ct.type ? `${ct.type}${ct.barrier !== undefined && ct.barrier !== null ? ' ' + ct.barrier : ''} (${ct.duration || 1}t)` : '—';
                  return `
                    <tr>
                      <td>
                        <b>${esc(r.name)}</b> <span class="tag" style="background:#10222a;color:#7dd3fc">v${Number(r.version || 1)}</span><br>
                        <small style="color:var(--muted)">ID: ${esc(r.id)} · ${r.source === 'system' ? 'Nativo' : 'ADM'}</small>
                      </td>
                      <td>
                        <span class="tag">${r.targetType === 'hybrid' ? '⚡ Híbrida' : '🤖 Dashboard'}</span>
                        <small style="color:#94a3b8;margin-left:4px">${esc(ctStr)}</small>
                      </td>
                      <td>
                        ${isPub
                          ? '<span class="tag" style="background:#0c3125;color:#00f5a0">🌐 Público</span>'
                          : '<span class="tag" style="background:#172554;color:#93c5fd">🔒 Privado (ADM)</span>'
                        }
                      </td>
                      <td>
                        ${isLocked
                          ? '<span class="premium-lock-badge">🔑 Chave Premium</span>'
                          : '<span class="tag" style="background:#0c3125;color:#00f5a0">🟢 Liberado</span>'
                        }
                      </td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap">
                          ${r.source !== 'system'
                            ? (isPub
                              ? `<button type="button" class="btn small" onclick="AuthSystem.toggleRobotPublish('${esc(r.id)}', false)">🙈 Tornar Privado</button>`
                              : `<button type="button" class="btn small primary" onclick="AuthSystem.toggleRobotPublish('${esc(r.id)}', true)">🌐 Publicar</button>`)
                            : ''
                          }
                          ${r.source !== 'system'
                            ? `<button type="button" class="btn small" onclick="AuthSystem.adminBumpRobotVersion('${esc(r.id)}')">⬆ Nova Versão</button>`
                            : ''
                          }
                          ${isLocked
                            ? `<button type="button" class="btn small primary" onclick="AuthSystem.setGlobalRobotStatus('${esc(r.id)}', 'unlocked')">🔓 Liberar</button>`
                            : `<button type="button" class="btn small" style="border-color:#ffd166;color:#ffd166" onclick="AuthSystem.setGlobalRobotStatus('${esc(r.id)}', 'locked')">🔒 Fechar</button>`
                          }
                          ${r.source !== 'system'
                            ? `<button type="button" class="btn small danger" onclick="AuthSystem.deleteGlobalRobot('${esc(r.id)}')">🗑 Remover</button>`
                            : ''
                          }
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('') : '<tr><td colspan="5">Nenhum robô registado.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    async adminPublishRobot() {
      const selId = document.getElementById('admAddRobotFromCatalogSelect')?.value || '';
      const rawJson = String(document.getElementById('admAddRobotJsonInput')?.value || '').trim();
      const status = document.getElementById('admAddRobotStatusSelect')?.value === 'locked' ? 'locked' : 'unlocked';
      const visVal = document.getElementById('admAddRobotVisibilitySelect')?.value || 'private';
      const publish = visVal === 'published';

      let strategy = null;
      if (rawJson) {
        try {
          strategy = JSON.parse(rawJson);
        } catch (err) {
          if (typeof window.toast === 'function') window.toast('❌ JSON inválido: ' + err.message);
          return;
        }
      } else if (selId) {
        strategy = (window.state?.strategies || []).find(s => s.id === selId) || null;
      }

      if (!strategy || !strategy.name) {
        if (typeof window.toast === 'function') window.toast('Selecione um robô válido ou cole um JSON válido.');
        return;
      }

      const clone = JSON.parse(JSON.stringify(strategy));
      delete clone.createdByAI;
      delete clone.aiGenerated;
      delete clone.aiSource;

      try {
        await apiJson('/api/admin/robots', {
          method: 'POST',
          body: JSON.stringify({ strategy: clone, status, publish, visibility: visVal })
        });
        if (typeof window.toast === 'function') {
          window.toast(`✓ Robô "${clone.name}" guardado como ${publish ? 'PÚBLICO' : 'PRIVADO (apenas ADM)'}.`);
        }
        await this.syncGlobalRobotsCatalog();
        await this.loadAdminTabData('robots');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async toggleRobotPublish(robotId, publish) {
      try {
        await apiJson(`/api/admin/robots/${encodeURIComponent(robotId)}/publish`, {
          method: 'PATCH',
          body: JSON.stringify({ publish: Boolean(publish) })
        });
        if (typeof window.toast === 'function') {
          window.toast(publish ? '🌐 Robô publicado no catálogo público!' : '🔒 Robô movido para Privado (visível apenas no ADM).');
        }
        await this.syncGlobalRobotsCatalog();
        await this.loadAdminTabData('robots');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async adminBumpRobotVersion(robotId) {
      try {
        const res = await apiJson(`/api/admin/robots/${encodeURIComponent(robotId)}`, {
          method: 'PUT',
          body: JSON.stringify({ note: 'Atualização de versão pelo administrador' })
        });
        if (typeof window.toast === 'function') {
          window.toast(`⬆ Robô "${res.robot?.name || robotId}" atualizado para v${res.robot?.version || '?'}.`);
        }
        await this.syncGlobalRobotsCatalog();
        await this.loadAdminTabData('robots');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    renderAdminStrategiesRegistry(container, strategies, filters = {}) {
      const q = filters.q || '';
      const origin = filters.origin || 'all';
      const target = filters.target || 'all';
      const status = filters.status || 'all';

      const activeCnt = strategies.filter(s => s.status === 'active').length;
      const aiCnt = strategies.filter(s => s.origin === 'ai').length;
      const uniqueOwners = new Set(strategies.map(s => s.ownerUserId)).size;

      container.innerHTML = `
        <div class="adm-kpi-grid" style="margin-bottom:14px">
          <div class="card"><div class="label">Estratégias Registadas</div><div class="value">${strategies.length}</div></div>
          <div class="card"><div class="label">Ativas</div><div class="value profit">${activeCnt}</div></div>
          <div class="card"><div class="label">Geradas por IA</div><div class="value" style="color:#c084fc">${aiCnt}</div></div>
          <div class="card"><div class="label">Criadores Únicos</div><div class="value" style="color:#38bdf8">${uniqueOwners}</div></div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="row">
            <div class="field" style="flex:2">
              <label>Pesquisar por nome, criador ou e-mail</label>
              <input id="admStratSearchInput" value="${esc(q)}" placeholder="Ex: over, youngarmindo079@gmail.com..." onkeydown="if(event.key==='Enter')AuthSystem.loadAdminTabData('strategiesRegistry')">
            </div>
            <div class="field">
              <label>Origem</label>
              <select id="admStratOriginFilter" onchange="AuthSystem.loadAdminTabData('strategiesRegistry')">
                <option value="all" ${origin === 'all' ? 'selected' : ''}>Todas</option>
                <option value="ai" ${origin === 'ai' ? 'selected' : ''}>IA Kaizén</option>
                <option value="hybrid" ${origin === 'hybrid' ? 'selected' : ''}>Híbrida</option>
                <option value="manual" ${origin === 'manual' ? 'selected' : ''}>Manual</option>
                <option value="system" ${origin === 'system' ? 'selected' : ''}>Sistema</option>
              </select>
            </div>
            <div class="field">
              <label>Tela / Tipo</label>
              <select id="admStratTargetFilter" onchange="AuthSystem.loadAdminTabData('strategiesRegistry')">
                <option value="all" ${target === 'all' ? 'selected' : ''}>Todos</option>
                <option value="dashboard" ${target === 'dashboard' ? 'selected' : ''}>Dashboard</option>
                <option value="hybrid" ${target === 'hybrid' ? 'selected' : ''}>Híbrida</option>
                <option value="accumulators" ${target === 'accumulators' ? 'selected' : ''}>Accumulators</option>
                <option value="turbos" ${target === 'turbos' ? 'selected' : ''}>Turbos</option>
              </select>
            </div>
            <div class="field">
              <label>Estado</label>
              <select id="admStratStatusFilter" onchange="AuthSystem.loadAdminTabData('strategiesRegistry')">
                <option value="all" ${status === 'all' ? 'selected' : ''}>Todos</option>
                <option value="active" ${status === 'active' ? 'selected' : ''}>Ativa</option>
                <option value="disabled" ${status === 'disabled' ? 'selected' : ''}>Desativada</option>
                <option value="archived" ${status === 'archived' ? 'selected' : ''}>Arquivada</option>
              </select>
            </div>
            <div style="align-self:flex-end">
              <button type="button" class="btn primary" onclick="AuthSystem.loadAdminTabData('strategiesRegistry')">🔎 Filtrar</button>
            </div>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0">Registo Central de Estratégias (${strategies.length})</h3>
            <button type="button" class="btn small" onclick="AuthSystem.loadAdminTabData('strategiesRegistry')">↻ Atualizar</button>
          </div>
          <div class="tablewrap" style="max-height:580px">
            <table>
              <thead>
                <tr>
                  <th>Estratégia</th>
                  <th>Criador / Proprietário</th>
                  <th>Origem / Destino</th>
                  <th>Versão &amp; Mercados</th>
                  <th>Estado</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                ${strategies.length ? strategies.map(s => {
                  const mkts = Array.isArray(s.compatibleMarkets) && s.compatibleMarkets.length
                    ? s.compatibleMarkets.slice(0, 4).join(', ') + (s.compatibleMarkets.length > 4 ? ` +${s.compatibleMarkets.length - 4}` : '')
                    : '—';
                  const stColor = s.status === 'active' ? '#00f5a0' : (s.status === 'disabled' ? '#ff8da1' : '#ffd166');
                  return `
                    <tr>
                      <td>
                        <b>${esc(s.name)}</b><br>
                        <small style="color:var(--muted)">Chave: ${esc(s.strategyKey)}</small>
                      </td>
                      <td>
                        <b>${esc(s.ownerName || 'Utilizador')}</b><br>
                        <small style="color:#7dd3fc">${esc(s.ownerEmail || s.ownerUserId)}</small>
                      </td>
                      <td>
                        <span class="tag">${esc(String(s.origin || 'manual').toUpperCase())}</span>
                        <span class="tag">${esc(String(s.targetType || 'dashboard').toUpperCase())}</span>
                      </td>
                      <td>
                        <b>v${Number(s.version || 1)}</b><br>
                        <small style="color:var(--muted)">${esc(mkts)}</small>
                      </td>
                      <td>
                        <span class="tag" style="color:${stColor}">${esc(s.status)}</span>
                      </td>
                      <td>
                        <div style="display:flex;gap:5px;flex-wrap:wrap">
                          <button type="button" class="btn small" onclick="AuthSystem.inspectAdminStrategy('${esc(s.id)}')">🔎 Inspecionar</button>
                          ${s.status !== 'active'
                            ? `<button type="button" class="btn small primary" onclick="AuthSystem.setAdminStrategyStatus('${esc(s.id)}', 'active')">✓ Ativar</button>`
                            : `<button type="button" class="btn small danger" onclick="AuthSystem.setAdminStrategyStatus('${esc(s.id)}', 'disabled')">⛔ Desativar</button>`
                          }
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('') : '<tr><td colspan="6">Nenhuma estratégia encontrada no registo central.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    },

    inspectAdminStrategy(stratRecordId) {
      const item = (this.cachedAdminStrategies || []).find(s => s.id === stratRecordId);
      if (!item) return;
      const body = document.getElementById('admStrategyInspectBody');
      if (!body) return;
      const hist = Array.isArray(item.history) ? item.history : [];
      const codeStr = item.strategy?.code || item.strategy?.js_code || JSON.stringify(item.strategy || {}, null, 2);

      body.innerHTML = `
        <div class="notice ok" style="margin-bottom:10px">
          <b>Proprietário Original (Imutável):</b> ${esc(item.ownerName || 'Utilizador')} (${esc(item.ownerEmail || item.ownerUserId)}) ·
          <b>Versão:</b> v${Number(item.version || 1)} · <b>Estado:</b> ${esc(item.status)}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:10px;font-size:12px">
          <div style="background:#081013;border:1px solid #163038;border-radius:8px;padding:8px"><b>Nome:</b><br>${esc(item.name)}</div>
          <div style="background:#081013;border:1px solid #163038;border-radius:8px;padding:8px"><b>Origem / Alvo:</b><br>${esc(item.origin)} · ${esc(item.targetType)}</div>
          <div style="background:#081013;border:1px solid #163038;border-radius:8px;padding:8px"><b>Atualizada em:</b><br>${fmtDate(item.updatedAt)}</div>
        </div>
        ${hist.length ? `
          <div style="margin-bottom:10px">
            <div class="label" style="margin-bottom:4px">Histórico de Versões</div>
            <div style="max-height:140px;overflow:auto;background:#071014;border:1px solid #163038;border-radius:8px;padding:8px;font-size:11px">
              ${hist.map(h => `<div>• <b>v${Number(h.version || 1)}</b> — ${fmtDate(h.updatedAt)} — ${esc(h.note || '')}</div>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="label" style="margin-bottom:4px">Definição / Código da Estratégia (Somente Leitura)</div>
        <pre style="margin:0;max-height:280px;overflow:auto;background:#04080a;border:1px solid #163038;border-radius:8px;padding:10px;font-size:11px;color:#cbd5e1"><code>${esc(codeStr)}</code></pre>
      `;
      if (typeof window.openModal === 'function') window.openModal('adminStrategyInspectModal');
    },

    async setAdminStrategyStatus(stratRecordId, nextStatus) {
      try {
        await apiJson(`/api/admin/strategies/${encodeURIComponent(stratRecordId)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus })
        });
        if (typeof window.toast === 'function') {
          window.toast(`✓ Estado da estratégia atualizado para ${nextStatus} (proprietário preservado).`);
        }
        await this.loadAdminTabData('strategiesRegistry');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async setGlobalRobotStatus(robotId, status) {
      try {
        await apiJson(`/api/admin/robots/${encodeURIComponent(robotId)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status })
        });
        if (typeof window.toast === 'function') {
          window.toast(status === 'locked' ? '🔒 Robô fechado com 🔑 Chave Premium.' : '🔓 Robô liberado para todos os utilizadores.');
        }
        await this.syncGlobalRobotsCatalog();
        await this.loadAdminTabData('robots');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async deleteGlobalRobot(robotId) {
      try {
        await apiJson(`/api/admin/robots/${encodeURIComponent(robotId)}`, { method: 'DELETE' });
        if (typeof window.toast === 'function') window.toast('🗑 Robô removido.');
        await this.syncGlobalRobotsCatalog();
        await this.loadAdminTabData('robots');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async toggleUserUnlimited(userId, nextTier) {
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/access`, {
          method: 'PATCH',
          body: JSON.stringify({ tier: nextTier })
        });
        if (typeof window.toast === 'function') {
          window.toast(nextTier === 'unlimited' ? '✨ Acesso ilimitado ativado!' : 'Plano revertido para normal (2).');
        }
        await this.loadAdminTabData(this.adminActiveTab);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async setUserAiLimit(userId) {
      const inp = document.getElementById(`admUserLimitInput_${userId}`);
      const val = Number(inp?.value);
      if (!Number.isInteger(val) || val < 0 || val > 10000) {
        if (typeof window.toast === 'function') window.toast('Informe um limite numérico inteiro entre 0 e 10000.');
        return;
      }
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/access`, {
          method: 'PATCH',
          body: JSON.stringify({ limit: val })
        });
        if (typeof window.toast === 'function') {
          window.toast(`✓ Limite exato de IA definido para ${val} estratégia(s).`);
        }
        await this.loadAdminTabData(this.adminActiveTab);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    openBanModal(userId) {
      const user = this.cachedAdminUsers.find(u => u.id === userId);
      if (!user) return;
      this.activeBanTargetUser = user;
      const targetEl = document.getElementById('admBanTargetLabel');
      if (targetEl) targetEl.textContent = `${user.name || 'Utilizador'} (${user.email})`;
      const reasonEl = document.getElementById('admBanReasonInput');
      if (reasonEl) reasonEl.value = '';
      const modeEl = document.getElementById('admBanDurationSelect');
      if (modeEl) modeEl.value = '24h';
      const customWrap = document.getElementById('admBanCustomMinutesWrap');
      if (customWrap) customWrap.style.display = 'none';
      if (typeof window.openModal === 'function') window.openModal('adminBanModal');
    },

    onBanDurationChange() {
      const modeEl = document.getElementById('admBanDurationSelect');
      const customWrap = document.getElementById('admBanCustomMinutesWrap');
      if (customWrap && modeEl) {
        customWrap.style.display = modeEl.value === 'custom' ? 'flex' : 'none';
      }
    },

    async confirmBanUser() {
      if (!this.activeBanTargetUser) return;
      const reason = String(document.getElementById('admBanReasonInput')?.value || '').trim();
      const durVal = document.getElementById('admBanDurationSelect')?.value || '24h';
      const customMin = Number(document.getElementById('admBanCustomMinutesInput')?.value || 0);

      if (!reason) {
        if (typeof window.toast === 'function') window.toast('Informe o motivo do banimento.');
        return;
      }

      const payload = { reason };
      if (durVal === 'permanent') {
        payload.permanent = true;
      } else if (durVal === 'custom') {
        if (!Number.isFinite(customMin) || customMin < 1) {
          if (typeof window.toast === 'function') window.toast('Informe uma duração personalizada válida em minutos.');
          return;
        }
        payload.durationMinutes = customMin;
      } else {
        payload.durationPreset = durVal;
      }

      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(this.activeBanTargetUser.id)}/ban`, {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        if (typeof window.closeModal === 'function') window.closeModal('adminBanModal');
        if (typeof window.toast === 'function') window.toast('⛔ Utilizador banido e sessões revogadas.');
        await this.loadAdminTabData(this.adminActiveTab);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async unbanUser(userId) {
      try {
        await apiJson(`/api/admin/users/${encodeURIComponent(userId)}/unban`, {
          method: 'POST',
          body: '{}'
        });
        if (typeof window.toast === 'function') window.toast('✓ Banimento levantado.');
        await this.loadAdminTabData(this.adminActiveTab);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async quickBlockEmail(email) {
      const reason = 'Bloqueado pela administração na gestão de utilizadores.';
      try {
        await apiJson('/api/admin/blocked-emails', {
          method: 'POST',
          body: JSON.stringify({ email, reason })
        });
        if (typeof window.toast === 'function') window.toast(`🚫 E-mail ${email} adicionado à lista de não permitidos.`);
        await this.loadAdminTabData(this.adminActiveTab);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async addBlockedEmail() {
      const email = String(document.getElementById('admBlockEmailInput')?.value || '').trim().toLowerCase();
      const reason = String(document.getElementById('admBlockEmailReasonInput')?.value || '').trim() || 'Bloqueado pela administração.';
      if (!email) {
        if (typeof window.toast === 'function') window.toast('Informe o e-mail a bloquear.');
        return;
      }
      try {
        await apiJson('/api/admin/blocked-emails', {
          method: 'POST',
          body: JSON.stringify({ email, reason })
        });
        if (typeof window.toast === 'function') window.toast('🚫 E-mail bloqueado.');
        await this.loadAdminTabData('blockedEmails');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async removeBlockedEmail(id) {
      try {
        await apiJson(`/api/admin/blocked-emails/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (typeof window.toast === 'function') window.toast('✓ E-mail removido da lista de bloqueio.');
        await this.loadAdminTabData('blockedEmails');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async updateRequestStatus(reqId, status, adminReply) {
      try {
        const body = { status };
        if (adminReply !== undefined) body.adminReply = adminReply;
        await apiJson(`/api/admin/requests/${encodeURIComponent(reqId)}`, {
          method: 'PATCH',
          body: JSON.stringify(body)
        });
        if (typeof window.toast === 'function') window.toast(`✓ Estado atualizado para "${status}".`);
        await this.loadAdminTabData(this.adminActiveTab);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    openRequestDetailModal(reqId) {
      const item = this.cachedAdminRequests.find(r => r.id === reqId);
      if (!item) return;
      this.activeRequestModalItem = item;
      const metaEl = document.getElementById('admReqModalMeta');
      const msgEl = document.getElementById('admReqModalMessage');
      const statusSel = document.getElementById('admReqModalStatus');
      const replyEl = document.getElementById('admReqModalReply');
      if (metaEl) {
        metaEl.innerHTML = `<b>${esc(item.user_name || 'Utilizador')}</b> (${esc(item.user_email)} · ${esc(item.user_country || '—')}) · ${fmtDate(item.created_at)}`;
      }
      if (msgEl) msgEl.textContent = item.message || '';
      if (statusSel) statusSel.value = item.status || 'Novo';
      if (replyEl) replyEl.value = item.admin_reply || '';
      if (typeof window.openModal === 'function') window.openModal('adminRequestModal');
    },

    async saveRequestModal() {
      if (!this.activeRequestModalItem) return;
      const status = document.getElementById('admReqModalStatus')?.value || 'Respondido';
      const reply = String(document.getElementById('admReqModalReply')?.value || '').trim();
      await this.updateRequestStatus(this.activeRequestModalItem.id, status, reply);
      if (typeof window.closeModal === 'function') window.closeModal('adminRequestModal');
    },

    async rotateAdminCode() {
      const currentCode = String(document.getElementById('admCurrentCodeInput')?.value || '').trim();
      const newCode = String(document.getElementById('admNewCodeInput')?.value || '').trim();
      if (!currentCode || newCode.length < 4) {
        if (typeof window.toast === 'function') window.toast('Preencha o código atual e um novo código (mín. 4 caracteres).');
        return;
      }
      try {
        await apiJson('/api/admin/settings/rotate-code', {
          method: 'POST',
          body: JSON.stringify({ currentCode, newCode })
        });
        document.getElementById('admCurrentCodeInput').value = '';
        document.getElementById('admNewCodeInput').value = '';
        if (typeof window.toast === 'function') window.toast('🔐 Código administrativo atualizado com segurança!');
        await this.loadAdminTabData('settings');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    },

    async runManualApiCleanup() {
      try {
        const res = await apiJson('/api/admin/settings/run-cleanup', {
          method: 'POST',
          body: JSON.stringify({ days: 7 })
        });
        if (typeof window.toast === 'function') {
          window.toast(`🧹 Limpeza concluída: ${res.cleanedUsers} conta(s) inativa(s) há >= 7 dias limpa(s).`);
        }
        await this.loadAdminTabData('overview');
        this.switchAdminTab('settings');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast('❌ ' + err.message);
      }
    }
  };

  window.AuthSystem = AuthSystem;
})(window);
