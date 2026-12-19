(function () {
    'use strict';

    const SESSION_LABEL = 'eastRegionalSession';
    const LOCAL_AUTH_MODE = window.location.protocol === 'file:' ||
        ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname) ||
        window.location.hostname.endsWith('.test');
    let authClient;
    let localCsrfToken = '';
    let activeAccount = null;
    window.dashboardSupabaseClient = null;
    window.dashboardActiveAccount = null;
    let listedAccounts = [];
    let editingAccountId = null;
    let resolveReady;
    const ready = new Promise(resolve => {
        resolveReady = resolve;
    });
    window.dashboardAuthReady = ready;

    const byId = id => document.getElementById(id);

    let mapLoadPromise = null;
    function loadMapApplication() {
        if (mapLoadPromise) return mapLoadPromise;

        const scripts = [
            'resources/qgis2web_expressions.js',
            'resources/xlsx-lite.js',
            'resources/functions.js',
            'resources/ol.js',
            'resources/ol-layerswitcher.js',
            'resources/photon-geocoder-autocomplete.min.js',
            'resources/olms.js',
            'resources/kmz-layers.js?v=20261214.1',
            'resources/Autolinker.min.js',
            'resources/qgis2web.js?v=20261210.4',
            'resources/customer-map.js?v=20261219.1'
        ];

        const loadingMessage = byId('map-loading-message');
        if (loadingMessage) loadingMessage.textContent = 'Memuat komponen peta...';
        const scriptPromises = scripts.map(src => new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.async = false;
            script.src = src;
            script.onload = resolve;
            script.onerror = () => reject(new Error('Gagal memuat komponen peta: ' + src));
            document.body.appendChild(script);
        }));
        const chartScript = document.createElement('script');
        chartScript.src = 'https://cdn.jsdelivr.net/npm/chart.js';
        chartScript.onload = () => {
            if (typeof updateChart === 'function') {
                updateChart(customers);
                updateODCChart(customers);
            }
        };
        chartScript.onerror = () => {
            console.warn('[MAP] Chart.js tidak tersedia; grafik dinonaktifkan.');
        };
        document.body.appendChild(chartScript);

        mapLoadPromise = Promise.all(scriptPromises).catch(error => {
            console.error('[MAP] Pemuatan peta gagal:', error);
            if (loadingMessage) {
                loadingMessage.textContent =
                    `Peta gagal dimuat: ${error.message}. Periksa koneksi lalu muat ulang halaman.`;
            }
            return null;
        });
        return mapLoadPromise;
    }

    function setMessage(id, message) {
        const element = byId(id);
        if (element) element.textContent = message;
    }

    function getErrorMessage(error, fallback) {
        return error && error.message ? error.message : fallback;
    }

    function loadSupabaseSdk() {
        const hasClientFactory = () =>
            window.supabase && typeof window.supabase.createClient === 'function';
        if (hasClientFactory()) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
            script.onload = () => {
                if (!hasClientFactory()) {
                    reject(new Error('SDK Supabase termuat, tetapi fungsi createClient tidak tersedia.'));
                    return;
                }
                resolve();
            };
            script.onerror = () => reject(new Error('SDK Supabase gagal dimuat.'));
            document.head.appendChild(script);
        });
    }

    function getAuthClient() {
        if (!authClient || !authClient.auth || !authClient.functions) {
            throw new Error('Autentikasi Supabase belum siap. Muat ulang halaman dan coba lagi.');
        }
        return authClient;
    }

    async function accountApi(action, values) {
        if (LOCAL_AUTH_MODE) {
            const headers = { 'Content-Type': 'application/json' };
            if (localCsrfToken) headers['X-CSRF-Token'] = localCsrfToken;
            const response = await fetch('./local-account-api.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers,
                body: JSON.stringify({ action, ...(values || {}) })
            });
            let data;
            try {
                data = await response.json();
            } catch {
                throw new Error('Respons backend akun lokal tidak valid. Pastikan Laragon menjalankan PHP.');
            }
            if (data.csrfToken) localCsrfToken = data.csrfToken;
            if (!response.ok || data.error) {
                throw new Error(data.error || 'Layanan akun lokal tidak dapat dihubungi.');
            }
            return data;
        }

        const client = getAuthClient();
        const { data, error } = await client.functions.invoke('account-api', {
            body: { action, ...(values || {}) }
        });

        if (error) {
            let responseData = data;
            if (!responseData && error.context instanceof Response) {
                responseData = await error.context.clone().json().catch(() => null);
            }
            throw new Error(responseData && responseData.error
                ? responseData.error
                : error.message || 'Layanan akun tidak dapat dihubungi.');
        }
        if (!data || data.error) {
            throw new Error(data && data.error ? data.error : 'Respons layanan akun tidak valid.');
        }
        return data;
    }

    function loginAccount(account) {
        activeAccount = { userId: account.user_id, username: account.username, role: account.role };
        window.dashboardAccount = activeAccount;
        window.dashboardActiveAccount = activeAccount;
        window.dashboardSupabaseClient = authClient || null;
        window.dispatchEvent(new Event('dashboardaccountchange'));
        sessionStorage.setItem(SESSION_LABEL, account.username);
        byId('auth-session-label').textContent =
            `${activeAccount.username} ${activeAccount.role === 'admin' ? 'Admin' : 'User'}`;
        byId('auth-manage-users').hidden = activeAccount.role !== 'admin';
        byId('auth-project-running').hidden = activeAccount.role !== 'admin';
        setProfileMenuOpen(false);
        byId('auth-gate').hidden = true;
        document.body.classList.add('auth-ready');
        const mapLoading = byId('map-loading');
        if (mapLoading) {
            mapLoading.hidden = window.customerMapReady === true;
        }
        resolveReady(activeAccount);
        window.mapApplicationReady = loadMapApplication();
    }

    function showLogin() {
        activeAccount = null;
        window.dashboardAccount = null;
        window.dashboardActiveAccount = null;
        window.dashboardSupabaseClient = null;
        window.dispatchEvent(new Event('dashboardaccountchange'));
        const projectRunningMenu = byId('auth-project-running');
        if (projectRunningMenu) projectRunningMenu.hidden = true;
        setProfileMenuOpen(false);
        sessionStorage.removeItem(SESSION_LABEL);
        document.body.classList.remove('auth-ready');
        byId('auth-gate').hidden = false;
        byId('auth-setup-view').hidden = true;
        byId('auth-login-view').hidden = false;
        byId('user-management-modal').hidden = true;
        byId('change-password-modal').hidden = true;
        const runningModal = byId('project-running-modal');
        if (runningModal) runningModal.hidden = true;
        const runningToast = byId('project-running-toast');
        if (runningToast) runningToast.hidden = true;
        byId('auth-login-username').focus();
    }

    function showSetup() {
        byId('auth-subtitle').textContent = 'Buat admin pertama untuk digunakan bersama di semua perangkat.';
        byId('auth-setup-view').hidden = false;
        byId('auth-login-view').hidden = true;
        byId('auth-setup-username').focus();
    }

    function renderAccounts(accounts) {
        const list = byId('auth-account-list');
        list.replaceChildren();
        const missingIds = accounts.some(account => !account.user_id);
        if (missingIds) {
            setMessage(
                'admin-user-message',
                'Layanan akun belum mengirim ID akun. Deploy ulang Supabase Edge Function account-api sebelum mengubah atau menghapus akun.'
            );
        }
        accounts
            .sort((left, right) => left.username.localeCompare(right.username))
            .forEach(account => {
                const item = document.createElement('li');
                const info = document.createElement('div');
                info.className = 'auth-account-info';
                const name = document.createElement('span');
                const role = document.createElement('strong');
                name.textContent = account.username;
                role.textContent = account.role === 'admin' ? 'Admin' : 'User';
                info.append(name, role);
                const isActiveAccount = activeAccount && account.user_id === activeAccount.userId;
                if (isActiveAccount) {
                    const note = document.createElement('small');
                    note.textContent = 'Akun yang sedang digunakan';
                    info.appendChild(note);
                }

                const actions = document.createElement('div');
                actions.className = 'auth-account-actions';
                [
                    { action: 'edit', label: 'Ubah' },
                    { action: 'delete', label: 'Hapus' }
                ].forEach(({ action, label }) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.dataset.accountAction = action;
                    button.dataset.userId = account.user_id;
                    button.textContent = label;
                    if (isActiveAccount) button.title = 'Kelola akun yang sedang digunakan.';
                    actions.appendChild(button);
                });
                item.append(info, actions);
                list.appendChild(item);
            });
    }

    function setProfileMenuOpen(open) {
        const toggle = byId('auth-profile-toggle');
        const dropdown = byId('auth-profile-dropdown');
        if (!toggle || !dropdown) return;
        toggle.setAttribute('aria-expanded', String(open));
        dropdown.hidden = !open;
    }

    async function refreshAccounts() {
        const result = await accountApi('list');
        listedAccounts = result.accounts;
        renderAccounts(listedAccounts);
    }

    async function refreshAfterAccountChange(successMessage, fallback) {
        setMessage('admin-user-message', successMessage);
        try {
            await refreshAccounts();
        } catch (error) {
            setMessage('admin-user-message', `${successMessage} ${getErrorMessage(error, fallback)}`);
        }
    }

    function resetAccountEditor() {
        editingAccountId = null;
        byId('admin-user-form').reset();
        byId('admin-username-help').textContent = 'Username ini digunakan untuk masuk ke akun.';
        byId('admin-password-label').textContent = 'Password (minimal 8 karakter)';
        byId('admin-password-help').textContent = 'Buat password untuk akun ini. Password minimal 8 karakter.';
        byId('admin-new-password').required = true;
        byId('admin-new-password').minLength = 8;
        byId('admin-new-password').placeholder = '';
        byId('admin-user-submit').textContent = 'Tambah Akun';
        byId('admin-user-cancel-edit').hidden = true;
    }

    function editAccount(account) {
        editingAccountId = account.user_id;
        byId('admin-new-username').value = account.username;
        byId('admin-username-help').textContent = 'Username saat ini sudah terisi. Ubah hanya jika ingin mengganti username akun.';
        byId('admin-new-role').value = account.role;
        byId('admin-new-password').value = '';
        byId('admin-password-label').textContent = 'Password baru (opsional)';
        byId('admin-password-help').textContent = 'Password lama tidak perlu diisi. Biarkan kolom ini kosong untuk mempertahankan password lama, atau isi password baru minimal 8 karakter.';
        byId('admin-new-password').required = false;
        byId('admin-new-password').minLength = 0;
        byId('admin-new-password').placeholder = 'Opsional, minimal 8 karakter';
        byId('admin-user-submit').textContent = 'Simpan Perubahan';
        byId('admin-user-cancel-edit').hidden = false;
        setMessage('admin-user-message', `Mengubah akun "${account.username}". Simpan perubahan dengan tombol di atas.`);
        byId('admin-user-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
        byId('admin-new-username').focus();
    }

    async function signIn(username, password) {
        if (LOCAL_AUTH_MODE) {
            const result = await accountApi('login', { username, password });
            loginAccount(result.account);
            return;
        }
        const email = `${username.trim().toLowerCase()}@accounts.eastregional.invalid`;
        const { error } = await getAuthClient().auth.signInWithPassword({ email, password });
        if (error) throw new Error('Username atau password salah.');
        const result = await accountApi('me');
        loginAccount(result.account);
    }

    function bindEvents() {
        byId('auth-profile-toggle').addEventListener('click', () => {
            const isOpen = byId('auth-profile-toggle').getAttribute('aria-expanded') === 'true';
            setProfileMenuOpen(!isOpen);
        });
        document.addEventListener('click', event => {
            if (!byId('auth-profile-menu').contains(event.target)) {
                setProfileMenuOpen(false);
            }
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && byId('auth-profile-toggle').getAttribute('aria-expanded') === 'true') {
                setProfileMenuOpen(false);
                byId('auth-profile-toggle').focus();
            }
        });

        byId('auth-setup-form').addEventListener('submit', async event => {
            event.preventDefault();
            const button = event.currentTarget.querySelector('button[type="submit"]');
            button.disabled = true;
            setMessage('auth-setup-message', '');
            try {
                const username = byId('auth-setup-username').value;
                const password = byId('auth-setup-password').value;
                const setupKey = byId('auth-setup-key').value;
                await accountApi('setup', { username, password, setupKey });
                await signIn(username, password);
            } catch (error) {
                const message = getErrorMessage(error, 'Admin pertama gagal dibuat.');
                if (message.includes('sudah dibuat')) {
                    byId('auth-setup-view').hidden = true;
                    byId('auth-login-view').hidden = false;
                    setMessage('auth-login-message', message);
                    byId('auth-login-username').focus();
                } else {
                    setMessage('auth-setup-message', message);
                }
            } finally {
                button.disabled = false;
            }
        });

        byId('auth-login-form').addEventListener('submit', async event => {
            event.preventDefault();
            const button = byId('auth-login-button');
            button.disabled = true;
            setMessage('auth-login-message', '');
            try {
                await signIn(byId('auth-login-username').value, byId('auth-login-password').value);
            } catch (error) {
                setMessage('auth-login-message', getErrorMessage(error, 'Login gagal.'));
            } finally {
                button.disabled = false;
            }
        });

        byId('auth-logout').addEventListener('click', async () => {
            setProfileMenuOpen(false);
            if (LOCAL_AUTH_MODE) {
                try {
                    await accountApi('logout');
                    showLogin();
                } catch (error) {
                    setMessage('auth-login-message', getErrorMessage(error, 'Logout gagal. Silakan coba lagi.'));
                }
                return;
            }
            const { error } = await getAuthClient().auth.signOut();
            if (error) {
                console.error('[AUTH] Logout gagal:', error);
                setMessage('auth-login-message', 'Logout gagal. Silakan coba lagi.');
                return;
            }
            showLogin();
        });

        byId('auth-change-password').addEventListener('click', () => {
            setProfileMenuOpen(false);
            setMessage('change-password-message', '');
            byId('change-password-form').reset();
            byId('change-password-modal').hidden = false;
            byId('auth-current-password').focus();
        });
        byId('change-password-close').addEventListener('click', () => {
            byId('change-password-modal').hidden = true;
        });
        byId('change-password-modal').addEventListener('click', event => {
            if (event.target === byId('change-password-modal')) {
                byId('change-password-modal').hidden = true;
            }
        });
        byId('change-password-form').addEventListener('submit', async event => {
            event.preventDefault();
            const form = event.currentTarget;
            const button = byId('change-password-submit');
            const newPassword = byId('auth-new-password').value;
            button.disabled = true;
            setMessage('change-password-message', '');
            try {
                if (newPassword !== byId('auth-confirm-password').value) {
                    throw new Error('Konfirmasi password baru tidak sama.');
                }
                await accountApi('change-password', {
                    currentPassword: byId('auth-current-password').value,
                    newPassword
                });
                form.reset();
                setMessage('change-password-message', 'Password berhasil diubah.');
            } catch (error) {
                setMessage('change-password-message', getErrorMessage(error, 'Password gagal diubah.'));
            } finally {
                button.disabled = false;
            }
        });

        byId('auth-manage-users').addEventListener('click', async () => {
            setProfileMenuOpen(false);
            if (activeAccount && activeAccount.role === 'admin') {
                setMessage('admin-user-message', '');
                try {
                    resetAccountEditor();
                    await refreshAccounts();
                    byId('user-management-modal').hidden = false;
                    byId('admin-new-username').focus();
                } catch (error) {
                    setMessage('admin-user-message', getErrorMessage(error, 'Daftar akun gagal dimuat.'));
                }
            }
        });
        byId('user-management-close').addEventListener('click', () => {
            byId('user-management-modal').hidden = true;
        });
        byId('user-management-modal').addEventListener('click', event => {
            if (event.target === byId('user-management-modal')) {
                byId('user-management-modal').hidden = true;
            }
        });
        byId('admin-user-cancel-edit').addEventListener('click', resetAccountEditor);
        byId('auth-account-list').addEventListener('click', async event => {
            const button = event.target instanceof Element
                ? event.target.closest('button[data-account-action]')
                : null;
            if (!button || button.disabled) return;

            const userId = button.dataset.userId;
            if (!userId) {
                setMessage(
                    'admin-user-message',
                    'ID akun tidak tersedia dari server. Deploy ulang Supabase Edge Function account-api.'
                );
                return;
            }
            const account = listedAccounts.find(item => item.user_id === userId);
            if (!account) {
                setMessage('admin-user-message', 'Data akun sudah berubah. Tutup lalu buka kembali Kelola Akun.');
                return;
            }
            if (button.dataset.accountAction === 'edit') {
                editAccount(account);
                return;
            }
            if (button.dataset.accountAction !== 'delete') return;
            const isActiveAccount = activeAccount && account.user_id === activeAccount.userId;
            const confirmation = isActiveAccount
                ? `Hapus akun yang sedang digunakan, "${account.username}"? Anda akan keluar setelah akun dihapus.`
                : `Hapus akun "${account.username}"? Tindakan ini tidak dapat dibatalkan.`;
            if (!window.confirm(confirmation)) return;

            button.disabled = true;
            setMessage('admin-user-message', '');
            try {
                await accountApi('delete', { userId: account.user_id });
                if (isActiveAccount) {
                    try {
                        if (LOCAL_AUTH_MODE) {
                            await accountApi('logout');
                        } else {
                            const { error } = await getAuthClient().auth.signOut({ scope: 'local' });
                            if (error) console.error('[AUTH] Sesi lokal gagal dihapus setelah akun dihapus:', error);
                        }
                    } catch (error) {
                        console.error('[AUTH] Sesi lokal gagal dihapus setelah akun dihapus:', error);
                    }
                    showLogin();
                    setMessage('auth-login-message', `Akun "${account.username}" berhasil dihapus.`);
                    return;
                }
                if (editingAccountId === account.user_id) resetAccountEditor();
                await refreshAfterAccountChange(
                    `Akun "${account.username}" berhasil dihapus.`,
                    'Daftar akun gagal diperbarui.'
                );
            } catch (error) {
                setMessage('admin-user-message', getErrorMessage(error, 'Akun gagal dihapus.'));
            } finally {
                button.disabled = false;
            }
        });

        byId('admin-user-form').addEventListener('submit', async event => {
            event.preventDefault();
            const form = event.currentTarget;
            const button = byId('admin-user-submit');
            button.disabled = true;
            setMessage('admin-user-message', '');
            try {
                const action = editingAccountId ? 'update' : 'create';
                const values = {
                    username: byId('admin-new-username').value,
                    password: byId('admin-new-password').value,
                    role: byId('admin-new-role').value
                };
                if (editingAccountId) values.userId = editingAccountId;
                const result = await accountApi(action, values);
                const successMessage = editingAccountId
                    ? 'Akun berhasil diperbarui.'
                    : 'Akun bersama berhasil ditambahkan.';
                const updatedActiveAccount = result.account &&
                    result.account.user_id === activeAccount.userId;
                resetAccountEditor();
                if (updatedActiveAccount) {
                    activeAccount = {
                        userId: result.account.user_id,
                        username: result.account.username,
                        role: result.account.role
                    };
                    sessionStorage.setItem(SESSION_LABEL, activeAccount.username);
                    byId('auth-session-label').textContent =
                        `${activeAccount.username} ${activeAccount.role === 'admin' ? 'Admin' : 'User'}`;
                    byId('auth-manage-users').hidden = activeAccount.role !== 'admin';
                    byId('auth-project-running').hidden = activeAccount.role !== 'admin';
                    window.dashboardActiveAccount = activeAccount;
                    window.dashboardSupabaseClient = authClient || null;
                    window.dispatchEvent(new Event('dashboardaccountchange'));
                    if (activeAccount.role !== 'admin') {
                        byId('user-management-modal').hidden = true;
                        setMessage('admin-user-message', successMessage);
                        return;
                    }
                }
                await refreshAfterAccountChange(successMessage, 'Daftar akun gagal diperbarui.');
            } catch (error) {
                setMessage('admin-user-message', getErrorMessage(error, 'Akun gagal disimpan.'));
            } finally {
                button.disabled = false;
            }
        });
    }

    async function initialize() {
        bindEvents();
        if (LOCAL_AUTH_MODE) {
            if (window.location.protocol === 'file:') {
                const message = 'Buka aplikasi melalui URL Laragon, misalnya http://localhost/AND/, bukan file://.';
                byId('auth-subtitle').textContent = message;
                setMessage('auth-login-message', message);
                byId('auth-login-view').hidden = false;
                return;
            }
            const setupKey = byId('auth-setup-key');
            setupKey.hidden = true;
            setupKey.previousElementSibling.hidden = true;
            setupKey.required = false;
            try {
                const status = await accountApi('status');
                if (status.account) {
                    loginAccount(status.account);
                } else if (status.hasAccounts) {
                    byId('auth-login-view').hidden = false;
                } else {
                    showSetup();
                }
            } catch (error) {
                const message = getErrorMessage(error, 'Layanan akun lokal gagal dimuat.');
                byId('auth-subtitle').textContent = message;
                setMessage('auth-login-message', message);
                byId('auth-login-view').hidden = false;
                console.error('[AUTH] Inisialisasi autentikasi lokal gagal:', error);
            }
            return;
        }

        const config = window.EAST_REGIONAL_SUPABASE;
        if (!config || !config.url || !config.anonKey ||
            config.url.includes('YOUR-PROJECT') || config.anonKey.includes('YOUR-ANON-KEY')) {
            const message = 'Backend akun belum dikonfigurasi. Isi URL dan anon key Supabase di resources/supabase-config.js.';
            byId('auth-subtitle').textContent = message;
            setMessage('auth-login-message', message);
            byId('auth-login-view').hidden = false;
            console.error('[AUTH] Konfigurasi Supabase belum diisi.');
            return;
        }

        try {
            await loadSupabaseSdk();
            const client = window.supabase.createClient(config.url, config.anonKey, {
                auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
            });
            if (!client || !client.auth || !client.functions) {
                throw new Error('SDK Supabase tidak menghasilkan client autentikasi yang valid.');
            }
            authClient = client;
            const { data: { session }, error } = await getAuthClient().auth.getSession();
            if (error) throw error;
            if (session) {
                try {
                    const result = await accountApi('me');
                    loginAccount(result.account);
                    return;
                } catch (error) {
                    await getAuthClient().auth.signOut();
                    console.warn('[AUTH] Sesi sebelumnya tidak berlaku:', error);
                }
            }

            const status = await accountApi('status');
            if (status.hasAccounts) {
                byId('auth-login-view').hidden = false;
            } else {
                showSetup();
            }
        } catch (error) {
            const message = getErrorMessage(error, 'Layanan akun gagal dimuat.');
            byId('auth-subtitle').textContent = message;
            setMessage('auth-login-message', message);
            byId('auth-login-view').hidden = false;
            console.error('[AUTH] Inisialisasi autentikasi gagal:', error);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
})();
