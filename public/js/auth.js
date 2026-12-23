/* Login & Registration page logic */
(function () {
  const API = window.ClaimShieldAPI;

  function showAlert(msg, type = 'error') {
    const el = document.getElementById('auth-alert');
    if (!el) return;
    el.textContent = msg;
    el.className = `form-alert show ${type}`;
  }

  function clearAlert() {
    const el = document.getElementById('auth-alert');
    if (!el) return;
    el.textContent = '';
    el.className = 'form-alert';
  }

  // Redirect if already signed in
  API.get('/api/auth/me')
    .then(() => {
      window.location.replace('/dashboard.html');
    })
    .catch(() => {
      // Not authenticated — stay on auth page
    });

  // Password visibility toggles
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = document.getElementById(targetId);
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  // Demo quick-fill buttons on Login
  document.querySelectorAll('[data-demo-email]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emailInput = document.getElementById('login-email');
      const passInput = document.getElementById('login-password');
      if (emailInput && passInput) {
        emailInput.value = btn.getAttribute('data-demo-email');
        passInput.value = btn.getAttribute('data-demo-pass');
        clearAlert();
        API.toast(`Filled credentials for ${btn.querySelector('strong').textContent}`, 'info');
      }
    });
  });

  // Login Form
  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearAlert();
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;
      const submitBtn = document.getElementById('login-submit');

      if (!email || !password) {
        showAlert('Please enter both your email address and password.');
        return;
      }

      submitBtn.disabled = true;
      const origHtml = submitBtn.innerHTML;
      submitBtn.textContent = 'Signing in…';

      try {
        await API.post('/api/auth/login', { email, password });
        showAlert('Login successful! Redirecting to dashboard…', 'success');
        setTimeout(() => {
          window.location.href = '/dashboard.html';
        }, 300);
      } catch (err) {
        showAlert(err.message || 'Unable to sign in. Please check your credentials.');
        submitBtn.disabled = false;
        submitBtn.innerHTML = origHtml;
      }
    });
  }

  // Password strength meter on Register
  const regPassword = document.getElementById('reg-password');
  const meterBar = document.getElementById('pw-meter-bar');
  const pwHint = document.getElementById('pw-hint');
  if (regPassword && meterBar) {
    regPassword.addEventListener('input', () => {
      const val = regPassword.value;
      let score = 0;
      if (val.length >= 8) score += 25;
      if (/[A-Z]/.test(val)) score += 25;
      if (/[0-9]/.test(val)) score += 25;
      if (/[^A-Za-z0-9]/.test(val)) score += 25;

      meterBar.style.width = `${score}%`;
      if (score <= 25) {
        meterBar.style.background = '#ef4444';
        pwHint.textContent = 'Weak — add uppercase, numbers, and 8+ characters.';
      } else if (score <= 50) {
        meterBar.style.background = '#f59e0b';
        pwHint.textContent = 'Fair — add a symbol or number for stronger security.';
      } else if (score <= 75) {
        meterBar.style.background = '#0ea5a4';
        pwHint.textContent = 'Good password strength.';
      } else {
        meterBar.style.background = '#10b981';
        pwHint.textContent = 'Strong password.';
      }
    });
  }

  // Register Form
  const registerForm = document.getElementById('register-form');
  if (registerForm) {
    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearAlert();

      const full_name = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim();
      const phone = document.getElementById('reg-phone').value.trim();
      const policy_number = document.getElementById('reg-policy').value.trim();
      const password = document.getElementById('reg-password').value;
      const confirm = document.getElementById('reg-confirm').value;
      const roleEl = document.querySelector('input[name="role"]:checked');
      const role = roleEl ? roleEl.value : 'policyholder';
      const submitBtn = document.getElementById('register-submit');

      if (full_name.length < 2) {
        showAlert('Please enter your full name.');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showAlert('Please enter a valid email address.');
        return;
      }
      if (password.length < 8) {
        showAlert('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirm) {
        showAlert('Passwords do not match.');
        return;
      }

      submitBtn.disabled = true;
      const origHtml = submitBtn.innerHTML;
      submitBtn.textContent = 'Creating account…';

      try {
        await API.post('/api/auth/register', {
          full_name,
          email,
          phone,
          policy_number,
          password,
          role,
        });
        showAlert('Account created! Opening your dashboard…', 'success');
        setTimeout(() => {
          window.location.href = '/dashboard.html';
        }, 350);
      } catch (err) {
        showAlert(err.message || 'Unable to register account.');
        submitBtn.disabled = false;
        submitBtn.innerHTML = origHtml;
      }
    });
  }
})();
