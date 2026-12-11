(() => {
  'use strict';

  const MODULE_ID = 'utilities';

  // ==========================================================================
  // 1. IPv4 CIDR / Subnet Calculator Engine
  // ==========================================================================

  function intToIpv4(num) {
    const n = num >>> 0;
    return [
      (n >>> 24) & 255,
      (n >>> 16) & 255,
      (n >>> 8) & 255,
      n & 255
    ].join('.');
  }

  function intToBinaryMask(num) {
    const bin = (num >>> 0).toString(2).padStart(32, '0');
    return `${bin.slice(0, 8)}.${bin.slice(8, 16)}.${bin.slice(16, 24)}.${bin.slice(24, 32)}`;
  }

  function classifyIpv4(ipInt) {
    const a = (ipInt >>> 24) & 255;
    const b = (ipInt >>> 16) & 255;
    if (a === 10) return 'Private (RFC 1918)';
    if (a === 172 && b >= 16 && b <= 31) return 'Private (RFC 1918)';
    if (a === 192 && b === 168) return 'Private (RFC 1918)';
    if (a === 127) return 'Loopback';
    if (a === 169 && b === 254) return 'Link-Local (APIPA)';
    if (a === 100 && b >= 64 && b <= 127) return 'CGNAT (RFC 6598)';
    if (a >= 224 && a <= 239) return 'Multicast';
    if (a >= 240) return 'Reserved';
    return 'Public';
  }

  function parseCidr(input) {
    const raw = String(input || '').trim();
    const match = raw.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\s*\/\s*(\d{1,2})$/);
    if (!match) {
      throw new Error('Invalid CIDR format. Expected IPv4/prefix (e.g., 10.0.1.10/24).');
    }
    const octets = [match[1], match[2], match[3], match[4]].map(Number);
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      throw new Error('Each IPv4 octet must be between 0 and 255.');
    }
    const prefix = Number(match[5]);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
      throw new Error('CIDR prefix must be between /0 and /32.');
    }

    const ipInt = (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
    const maskInt = prefix === 0 ? 0 : ((0xFFFFFFFF << (32 - prefix)) >>> 0);
    const wildcardInt = (~maskInt) >>> 0;
    const networkInt = (ipInt & maskInt) >>> 0;
    const broadcastInt = (networkInt | wildcardInt) >>> 0;
    const totalAddresses = Math.pow(2, 32 - prefix);

    let usableHosts;
    let firstHostInt;
    let lastHostInt;
    if (prefix === 32) {
      usableHosts = 1;
      firstHostInt = networkInt;
      lastHostInt = networkInt;
    } else if (prefix === 31) {
      // RFC 3021 point-to-point link
      usableHosts = 2;
      firstHostInt = networkInt;
      lastHostInt = broadcastInt;
    } else {
      usableHosts = Math.max(0, totalAddresses - 2);
      firstHostInt = (networkInt + 1) >>> 0;
      lastHostInt = (broadcastInt - 1) >>> 0;
    }

    return {
      inputIp: intToIpv4(ipInt),
      cidr: `${intToIpv4(networkInt)}/${prefix}`,
      prefix,
      network: intToIpv4(networkInt),
      networkInt,
      broadcast: intToIpv4(broadcastInt),
      mask: intToIpv4(maskInt),
      wildcard: intToIpv4(wildcardInt),
      binaryMask: intToBinaryMask(maskInt),
      firstHost: intToIpv4(firstHostInt),
      lastHost: intToIpv4(lastHostInt),
      totalAddresses,
      usableHosts,
      scope: classifyIpv4(networkInt)
    };
  }

  function splitCidr(cidrInfo, targetPrefix, maxItems = 64) {
    const nextPrefix = Number(targetPrefix);
    if (!Number.isInteger(nextPrefix) || nextPrefix <= cidrInfo.prefix || nextPrefix > 32) {
      return [];
    }
    const count = Math.pow(2, nextPrefix - cidrInfo.prefix);
    const step = Math.pow(2, 32 - nextPrefix);
    const displayCount = Math.min(count, maxItems);
    const results = [];
    for (let i = 0; i < displayCount; i += 1) {
      const netInt = (cidrInfo.networkInt + i * step) >>> 0;
      const bcastInt = (netInt + step - 1) >>> 0;
      const first = nextPrefix >= 31 ? netInt : (netInt + 1) >>> 0;
      const last = nextPrefix >= 31 ? bcastInt : (bcastInt - 1) >>> 0;
      results.push({
        cidr: `${intToIpv4(netInt)}/${nextPrefix}`,
        range: `${intToIpv4(first)} – ${intToIpv4(last)}`,
        broadcast: intToIpv4(bcastInt)
      });
    }
    return { totalSubnets: count, shown: results };
  }

  // ==========================================================================
  // 2. Standard 5-Field Cron Parser & Next-Runs Calculator
  // ==========================================================================

  const MONTH_NAMES = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12
  };
  const DOW_NAMES = {
    SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6
  };
  const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTH_LABELS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function parseCronField(rawField, min, max, nameMap = null, isDow = false) {
    const field = String(rawField || '').trim().toUpperCase();
    if (!field) throw new Error('Empty cron field.');
    const isWildcard = field === '*';
    const values = new Set();

    const toNum = (token) => {
      if (nameMap && Object.prototype.hasOwnProperty.call(nameMap, token)) {
        return nameMap[token];
      }
      if (!/^\d+$/.test(token)) {
        throw new Error(`Invalid token "${token}"`);
      }
      let n = Number(token);
      if (isDow && n === 7) n = 0;
      if (n < min || n > max) {
        throw new Error(`Value ${n} out of range (${min}-${max})`);
      }
      return n;
    };

    for (const part of field.split(',')) {
      const seg = part.trim();
      if (!seg) throw new Error(`Empty segment in "${rawField}"`);

      let base = seg;
      let step = 1;
      if (seg.includes('/')) {
        const pieces = seg.split('/');
        if (pieces.length !== 2) throw new Error(`Invalid step syntax "${seg}"`);
        base = pieces[0];
        if (!/^\d+$/.test(pieces[1]) || Number(pieces[1]) <= 0) {
          throw new Error(`Invalid step value "${pieces[1]}"`);
        }
        step = Number(pieces[1]);
      }

      if (base === '*') {
        for (let v = min; v <= max; v += step) values.add(v);
      } else if (base.includes('-')) {
        const bounds = base.split('-');
        if (bounds.length !== 2) throw new Error(`Invalid range "${base}"`);
        const start = toNum(bounds[0]);
        let end = toNum(bounds[1]);
        if (isDow && bounds[1] === '7') end = 6;
        if (start > end) throw new Error(`Range start ${start} > end ${end}`);
        for (let v = start; v <= end; v += step) values.add(v);
      } else {
        const start = toNum(base);
        if (seg.includes('/')) {
          for (let v = start; v <= max; v += step) values.add(v);
        } else {
          values.add(start);
        }
      }
    }

    if (values.size === 0) throw new Error(`No matching values in "${rawField}"`);
    return {
      raw: rawField,
      isWildcard,
      values: Array.from(values).sort((a, b) => a - b)
    };
  }

  function describeCronField(parsed, unit, labelArr = null) {
    if (parsed.isWildcard) return `Every ${unit}`;
    const fmt = (v) => (labelArr ? labelArr[v] : String(v));
    if (parsed.values.length <= 6) {
      return `${parsed.values.map(fmt).join(', ')}`;
    }
    return `${parsed.raw} (${parsed.values.length} values)`;
  }

  function parseCron(expression, fromDate = new Date(), count = 10) {
    const clean = String(expression || '').trim().replace(/\s+/g, ' ');
    const parts = clean.split(' ');
    if (parts.length !== 5) {
      throw new Error(`Expected 5 fields (min hour dom month dow), got ${parts.length}.`);
    }

    const minute = parseCronField(parts[0], 0, 59);
    const hour = parseCronField(parts[1], 0, 23);
    const dom = parseCronField(parts[2], 1, 31);
    const month = parseCronField(parts[3], 1, 12, MONTH_NAMES);
    const dow = parseCronField(parts[4], 0, 6, DOW_NAMES, true);

    const minSet = new Set(minute.values);
    const hourSet = new Set(hour.values);
    const domSet = new Set(dom.values);
    const monthSet = new Set(month.values);
    const dowSet = new Set(dow.values);

    const dayMatches = (d) => {
      const dm = domSet.has(d.getDate());
      const dw = dowSet.has(d.getDay());
      if (dom.isWildcard && dow.isWildcard) return true;
      if (dom.isWildcard) return dw;
      if (dow.isWildcard) return dm;
      return dm || dw; // Standard Vixie cron OR semantics
    };

    const nextRuns = [];
    const cursor = new Date(fromDate.getTime());
    cursor.setSeconds(0, 0);
    cursor.setMinutes(cursor.getMinutes() + 1);

    const maxYear = cursor.getFullYear() + 8;
    let safety = 0;

    while (nextRuns.length < count && cursor.getFullYear() <= maxYear && safety < 50000) {
      safety += 1;
      if (!monthSet.has(cursor.getMonth() + 1)) {
        cursor.setMonth(cursor.getMonth() + 1, 1);
        cursor.setHours(0, 0, 0, 0);
        continue;
      }
      if (!dayMatches(cursor)) {
        cursor.setDate(cursor.getDate() + 1);
        cursor.setHours(0, 0, 0, 0);
        continue;
      }
      if (!hourSet.has(cursor.getHours())) {
        cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
        continue;
      }
      if (!minSet.has(cursor.getMinutes())) {
        cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
        continue;
      }
      nextRuns.push(new Date(cursor.getTime()));
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
    }

    const summary = [
      `Minute: ${describeCronField(minute, 'minute')}`,
      `Hour: ${describeCronField(hour, 'hour')}`,
      `Day: ${describeCronField(dom, 'day')}`,
      `Month: ${describeCronField(month, 'month', MONTH_LABELS)}`,
      `Weekday: ${describeCronField(dow, 'weekday', DOW_LABELS)}`
    ].join(' | ');

    return {
      expression: clean,
      fields: { minute, hour, dom, month, dow },
      summary,
      nextRuns
    };
  }

  // ==========================================================================
  // 3. Cryptographic Strong Password Generator
  // ==========================================================================

  const DEFAULT_SYMBOLS = '!@#$%^&*()-_=+[]{}|;:,.<>?';
  const AMBIGUOUS_RE = /[0O1lI]/g;

  function cryptoRandomInt(maxExclusive) {
    if (maxExclusive <= 1) return 0;
    const cryptoObj = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    if (!cryptoObj) {
      throw new Error('Web Crypto API (crypto.getRandomValues) is unavailable.');
    }
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let r;
    do {
      cryptoObj.getRandomValues(buf);
      r = buf[0];
    } while (r >= limit);
    return r % maxExclusive;
  }

  function generateStrongPassword(opts = {}) {
    const length = Math.max(8, Math.min(128, Number(opts.length) || 20));
    const excludeAmbiguous = Boolean(opts.excludeAmbiguous);
    const filterChars = (str) => (excludeAmbiguous ? str.replace(AMBIGUOUS_RE, '') : str);

    const pools = [];
    if (opts.upper !== false) pools.push(filterChars('ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
    if (opts.lower !== false) pools.push(filterChars('abcdefghijklmnopqrstuvwxyz'));
    if (opts.digits !== false) pools.push(filterChars('0123456789'));
    if (opts.symbols !== false) {
      const sym = String(opts.customSymbols ?? DEFAULT_SYMBOLS).trim() || DEFAULT_SYMBOLS;
      pools.push(sym);
    }

    const activePools = pools.filter((p) => p.length > 0);
    if (activePools.length === 0) {
      throw new Error('Select at least one character set.');
    }

    const combined = Array.from(new Set(activePools.join('').split(''))).join('');
    const chars = [];

    // Guarantee at least one character from each enabled pool
    for (const pool of activePools) {
      if (chars.length < length) {
        chars.push(pool[cryptoRandomInt(pool.length)]);
      }
    }
    while (chars.length < length) {
      chars.push(combined[cryptoRandomInt(combined.length)]);
    }

    // Fisher-Yates shuffle using Web Crypto
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const j = cryptoRandomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }

    const value = chars.join('');
    const entropyBits = Math.round(length * Math.log2(combined.length));
    return { value, length, entropyBits, poolSize: combined.length };
  }

  // ==========================================================================
  // 4. Zero-Dependency YAML Syntax & Lint Checker
  // ==========================================================================

  function validateYaml(rawText) {
    const text = String(rawText ?? '').replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    const errors = [];
    const warnings = [];
    const flowStack = [];

    let blockScalarIndent = null;
    let documents = 1;
    let keyCount = 0;
    // Stack of mapping scopes: { indent, keys: Set<string> }
    let scopes = [];

    const addError = (line, col, message) => errors.push({ line, col, message });
    const addWarning = (line, col, message) => warnings.push({ line, col, message });

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineNo = idx + 1;
      const line = lines[idx];

      // Skip blank lines
      if (!line.trim()) continue;

      const leadingWs = line.match(/^([ \t]*)/)[1];
      const indent = leadingWs.length;

      // Inside block scalar (| or >): ignore content indented deeper than parent
      if (blockScalarIndent !== null) {
        if (indent > blockScalarIndent) continue;
        blockScalarIndent = null;
      }

      // 1. Check for illegal Tab indentation
      const tabIdx = leadingWs.indexOf('\t');
      if (tabIdx >= 0) {
        addError(lineNo, tabIdx + 1, 'Tab character found in indentation. YAML requires spaces.');
      }

      const trimmed = line.trim();

      // Skip full-line comments
      if (trimmed.startsWith('#')) continue;

      // Document markers (--- / ...)
      if (/^---(\s.*)?$/.test(trimmed) || trimmed === '...') {
        if (idx > 0 && trimmed.startsWith('---')) documents += 1;
        scopes = [];
        continue;
      }

      // 2. Scan quotes and flow brackets/braces outside comments
      let inSingle = false;
      let inDouble = false;
      let commentPos = -1;

      for (let c = indent; c < line.length; c += 1) {
        const ch = line[c];
        if (inSingle) {
          if (ch === "'") {
            if (line[c + 1] === "'") {
              c += 1; // Escaped single quote ''
            } else {
              inSingle = false;
            }
          }
          continue;
        }
        if (inDouble) {
          if (ch === '\\') {
            c += 1;
            continue;
          }
          if (ch === '"') inDouble = false;
          continue;
        }

        if (ch === '#') {
          if (c === indent || /\s/.test(line[c - 1])) {
            commentPos = c;
            break;
          }
        } else if (ch === "'") {
          inSingle = true;
        } else if (ch === '"') {
          inDouble = true;
        } else if (ch === '[' || ch === '{') {
          flowStack.push({ ch, line: lineNo, col: c + 1 });
        } else if (ch === ']' || ch === '}') {
          const expected = ch === ']' ? '[' : '{';
          if (flowStack.length === 0) {
            addError(lineNo, c + 1, `Unexpected closing "${ch}" with no matching "${expected}".`);
          } else {
            const top = flowStack[flowStack.length - 1];
            if (top.ch !== expected) {
              addError(lineNo, c + 1, `Mismatched closing "${ch}"; expected match for "${top.ch}" from line ${top.line}.`);
            } else {
              flowStack.pop();
            }
          }
        }
      }

      if (inSingle) addError(lineNo, indent + 1, 'Unterminated single-quoted string.');
      if (inDouble) addError(lineNo, indent + 1, 'Unterminated double-quoted string.');

      // Skip block-level mapping checks while inside multiline flow collection
      if (flowStack.length > 0) continue;

      const content = (commentPos >= 0 ? line.slice(indent, commentPos) : line.slice(indent)).trimEnd();
      if (!content) continue;

      // Trailing whitespace warning
      if (/[ \t]+$/.test(line) && !trimmed.endsWith(':')) {
        addWarning(lineNo, line.length, 'Trailing whitespace.');
      }

      // List item handling (- ...)
      let effectiveIndent = indent;
      let mappingCandidate = content;
      const isListItem = /^-(?:\s+|$)/.test(content);

      if (isListItem) {
        // Pop scopes deeper than this list item
        while (scopes.length > 0 && scopes[scopes.length - 1].indent > indent) {
          scopes.pop();
        }
        // Reset mapping keys at the list-item's inner indent (new list element starts fresh map)
        const afterDash = content.slice(1);
        const spacesAfterDash = afterDash.match(/^(\s*)/)[1].length;
        effectiveIndent = indent + 1 + spacesAfterDash;
        scopes = scopes.filter((s) => s.indent < effectiveIndent);
        mappingCandidate = afterDash.trim();
        if (!mappingCandidate) continue;
      } else {
        // Pop deeper scopes and detect misaligned dedent (indenting deeper is normal nesting)
        const prevTopIndent = scopes.length > 0 ? scopes[scopes.length - 1].indent : 0;
        if (indent < prevTopIndent) {
          while (scopes.length > 0 && scopes[scopes.length - 1].indent > indent) {
            scopes.pop();
          }
          if (scopes.length > 0 && scopes[scopes.length - 1].indent !== indent) {
            const expectedIndents = scopes.map((s) => s.indent).join(', ');
            addError(lineNo, indent + 1, `Misaligned indentation (${indent} spaces; expected one of [${expectedIndents}]).`);
          }
        }
      }

      // Check mapping key: value (ignore quoted scalars or pure list values)
      if (!mappingCandidate.startsWith('"') && !mappingCandidate.startsWith("'")) {
        // Detect missing space after colon (e.g. "port:8080") while ignoring URLs & HH:MM:SS timestamps
        const badColon = mappingCandidate.match(/^([A-Za-z0-9_.-]+):([^\s/].*)$/);
        if (badColon && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(mappingCandidate) && !/^[a-zA-Z]+:\/\//.test(mappingCandidate)) {
          addError(
            lineNo,
            effectiveIndent + badColon[1].length + 2,
            `Missing space after ":" in "${badColon[1]}:${badColon[2].slice(0, 12)}".`
          );
          continue;
        }

        const keyMatch = mappingCandidate.match(/^([^:#\[\]{}]+?)\s*:(?:\s+(.*))?$/);
        if (keyMatch) {
          const keyName = keyMatch[1].trim();
          const valPart = (keyMatch[2] || '').trim();
          keyCount += 1;

          // Track duplicate keys in same scope
          let scope = scopes.find((s) => s.indent === effectiveIndent);
          if (!scope) {
            scope = { indent: effectiveIndent, keys: new Set() };
            scopes.push(scope);
          }
          if (scope.keys.has(keyName)) {
            addError(lineNo, effectiveIndent + 1, `Duplicate key "${keyName}" in the same mapping.`);
          } else {
            scope.keys.add(keyName);
          }

          // Detect block scalar indicator (|, >, |-, >-, |+, >+)
          if (/^[|>][+-]?\d*$/.test(valPart)) {
            blockScalarIndent = effectiveIndent;
          }
        }
      }
    }

    for (const unclosed of flowStack) {
      addError(unclosed.line, unclosed.col, `Unclosed "${unclosed.ch}".`);
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      stats: {
        lines: lines.length,
        documents,
        keys: keyCount
      }
    };
  }

  // Expose pure engines for unit/smoke testing
  window.OpsUtilities = {
    parseCidr,
    splitCidr,
    parseCron,
    generateStrongPassword,
    validateYaml
  };

  // ==========================================================================
  // 5. Ops Utilities UI Module Registration
  // ==========================================================================

  const SAMPLE_K8S_YAML = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: prod-edge-nginx
  labels:
    app: nginx
    env: prod
spec:
  replicas: 2
  selector:
    matchLabels:
      app: nginx
  template:
    metadata:
      labels:
        app: nginx
    spec:
      containers:
        - name: nginx
          image: nginx:1.27-alpine
          ports:
            - containerPort: 80
`;

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Ops Utilities',
    order: 60,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._activeTab = 'cidr'; // 'cidr' | 'cron' | 'password' | 'yaml'
      this._revealedPwdIds = new Set();

      ctx.onCleanup(ctx.bus.on('utilities:passwords-updated', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && this._activeTab === 'password') {
          this.renderPasswordHistory();
        }
      }));
      ctx.onCleanup(ctx.bus.on('vault:locked', () => {
        this._revealedPwdIds.clear();
        if (ctx.kernel.activeModuleId === MODULE_ID && this._activeTab === 'password') {
          this.renderPasswordHistory();
        }
      }));
      ctx.onCleanup(ctx.bus.on('vault:unlocked', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && this._activeTab === 'password') {
          this.renderPasswordHistory();
        }
      }));
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      if (ctx.params && ctx.params.tab) {
        this._activeTab = ctx.params.tab;
      }
      this.renderShell();
      this.switchTab(this._activeTab);
    },

    renderShell() {
      this._container.innerHTML = `
        <div class="view-header">
          <div>
            <h1 class="view-title">Ops Utilities</h1>
            <p class="view-subtitle">100% offline SysAdmin calculators &amp; validators — CIDR, Cron, Strong Passwords, and YAML Lint</p>
          </div>
          <div class="segmented-toggle" role="tablist" aria-label="Utility tools">
            <button type="button" class="segmented-btn" data-util-tab="cidr">CIDR / Subnet</button>
            <button type="button" class="segmented-btn" data-util-tab="cron">Cron Parser</button>
            <button type="button" class="segmented-btn" data-util-tab="password">Password Gen</button>
            <button type="button" class="segmented-btn" data-util-tab="yaml">YAML Check</button>
          </div>
        </div>
        <div id="util-pane" class="util-pane"></div>
      `;

      this._container.querySelectorAll('[data-util-tab]').forEach((btn) => {
        btn.addEventListener('click', () => this.switchTab(btn.dataset.utilTab));
      });
    },

    switchTab(tabId) {
      this._activeTab = tabId;
      this._container.querySelectorAll('[data-util-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.utilTab === tabId);
      });

      if (tabId === 'cidr') this.renderCidrTool();
      else if (tabId === 'cron') this.renderCronTool();
      else if (tabId === 'password') this.renderPasswordTool();
      else if (tabId === 'yaml') this.renderYamlTool();
    },

    // --- Tab 1: CIDR / Subnet ---
    renderCidrTool() {
      const { kernel } = this._ctx;
      const pane = this._container.querySelector('#util-pane');
      pane.innerHTML = `
        <div class="card">
          <div class="util-input-row">
            <div class="form-field" style="flex:1;min-width:220px">
              <label for="cidr-input">IPv4 / CIDR</label>
              <input id="cidr-input" class="input mono" type="text" value="10.0.1.10/24" placeholder="e.g. 192.168.10.0/24">
            </div>
            <div class="form-field" style="width:150px">
              <label for="cidr-split-prefix">Split Into Subnet</label>
              <select id="cidr-split-prefix" class="select mono"></select>
            </div>
          </div>
          <div class="toolbar" style="margin-top:8px">
            <span class="muted" style="font-size:12px">Quick:</span>
            ${['10.0.0.0/16', '10.0.1.0/24', '172.16.0.0/22', '192.168.1.0/26', '10.10.0.0/31'].map((ex) =>
              `<button type="button" class="btn btn-xs mono" data-cidr-preset="${ex}">${ex}</button>`
            ).join('')}
          </div>
        </div>
        <div id="cidr-output"></div>
      `;

      const input = pane.querySelector('#cidr-input');
      const splitSel = pane.querySelector('#cidr-split-prefix');
      const output = pane.querySelector('#cidr-output');

      const update = () => {
        try {
          const info = parseCidr(input.value);
          const prevSplit = Number(splitSel.value);
          let optsHtml = '<option value="">None</option>';
          for (let p = info.prefix + 1; p <= Math.min(info.prefix + 8, 32); p += 1) {
            optsHtml += `<option value="${p}" ${prevSplit === p ? 'selected' : ''}>/${p} (${Math.pow(2, p - info.prefix)} subnets)</option>`;
          }
          splitSel.innerHTML = optsHtml;

          const rows = [
            ['CIDR Network', info.cidr],
            ['Network Address', info.network],
            ['Broadcast Address', info.broadcast],
            ['Subnet Mask', info.mask],
            ['Wildcard Mask', info.wildcard],
            ['First Usable Host', info.firstHost],
            ['Last Usable Host', info.lastHost],
            ['Usable Hosts', info.usableHosts.toLocaleString()],
            ['Total Addresses', info.totalAddresses.toLocaleString()],
            ['Address Scope', info.scope],
            ['Binary Netmask', info.binaryMask]
          ];

          let splitHtml = '';
          const splitTarget = Number(splitSel.value);
          if (splitTarget > info.prefix) {
            const splitRes = splitCidr(info, splitTarget, 64);
            splitHtml = `
              <div class="card" style="margin-top:14px">
                <div class="card-header">
                  <h2 class="card-title">Subnet Split: ${kernel.escapeHtml(info.cidr)} &rarr; /${splitTarget} (${splitRes.totalSubnets} total${splitRes.totalSubnets > 64 ? ', showing first 64' : ''})</h2>
                </div>
                <div class="table-wrap">
                  <table class="data-table" style="min-width:520px">
                    <thead><tr><th>#</th><th>Subnet CIDR</th><th>Usable Range</th><th>Broadcast</th></tr></thead>
                    <tbody>
                      ${splitRes.shown.map((s, idx) => `
                        <tr>
                          <td class="mono muted">${idx + 1}</td>
                          <td class="mono" style="font-weight:600">${kernel.escapeHtml(s.cidr)}</td>
                          <td class="mono">${kernel.escapeHtml(s.range)}</td>
                          <td class="mono">${kernel.escapeHtml(s.broadcast)}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              </div>
            `;
          }

          output.innerHTML = `
            <div class="card">
              <div class="util-kv-grid">
                ${rows.map(([k, v]) => `
                  <div class="util-kv-item">
                    <div class="util-kv-label">${kernel.escapeHtml(k)}</div>
                    <div class="util-kv-val-row">
                      <span class="mono util-kv-val">${kernel.escapeHtml(v)}</span>
                      <button type="button" class="btn btn-xs" data-copy-val="${kernel.escapeHtml(v)}">Copy</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>
            ${splitHtml}
          `;

          output.querySelectorAll('[data-copy-val]').forEach((btn) => {
            btn.addEventListener('click', () => kernel.copyText(btn.dataset.copyVal, `Copied: ${btn.dataset.copyVal}`));
          });
        } catch (err) {
          output.innerHTML = `<div class="alert alert-danger">${kernel.escapeHtml(err.message)}</div>`;
        }
      };

      input.addEventListener('input', update);
      splitSel.addEventListener('change', update);
      pane.querySelectorAll('[data-cidr-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          input.value = btn.dataset.cidrPreset;
          splitSel.value = '';
          update();
        });
      });

      update();
    },

    // --- Tab 2: Cron Parser ---
    renderCronTool() {
      const { kernel } = this._ctx;
      const pane = this._container.querySelector('#util-pane');
      const presets = [
        { label: 'Every 5m', expr: '*/5 * * * *' },
        { label: 'Hourly', expr: '0 * * * *' },
        { label: 'Daily 02:00', expr: '0 2 * * *' },
        { label: 'Weekdays 09:00', expr: '0 9 * * 1-5' },
        { label: 'Weekly Sun 03:00', expr: '0 3 * * SUN' },
        { label: 'Monthly 1st 00:00', expr: '0 0 1 * *' }
      ];

      pane.innerHTML = `
        <div class="card">
          <div class="form-field">
            <label for="cron-input">5-Field Cron Expression (minute hour day-of-month month day-of-week)</label>
            <input id="cron-input" class="input mono" style="font-size:15px" type="text" value="*/15 9-17 * * 1-5" placeholder="*/15 9-17 * * 1-5">
          </div>
          <div class="toolbar" style="margin-top:10px">
            <span class="muted" style="font-size:12px">Presets:</span>
            ${presets.map((p) => `<button type="button" class="btn btn-xs" data-cron-preset="${p.expr}">${p.label} <span class="mono muted">(${p.expr})</span></button>`).join('')}
          </div>
        </div>
        <div id="cron-output"></div>
      `;

      const input = pane.querySelector('#cron-input');
      const output = pane.querySelector('#cron-output');

      const update = () => {
        try {
          const res = parseCron(input.value, new Date(), 10);
          output.innerHTML = `
            <div class="card">
              <div class="card-header">
                <h2 class="card-title">Schedule Breakdown</h2>
                <button type="button" class="btn btn-xs" id="cron-copy-expr">Copy Expression</button>
              </div>
              <div class="util-cron-summary mono">${kernel.escapeHtml(res.summary)}</div>
              <div class="util-kv-grid" style="margin-top:12px">
                <div class="util-kv-item"><div class="util-kv-label">Minute (0-59)</div><div class="mono">${kernel.escapeHtml(res.fields.minute.raw)}</div></div>
                <div class="util-kv-item"><div class="util-kv-label">Hour (0-23)</div><div class="mono">${kernel.escapeHtml(res.fields.hour.raw)}</div></div>
                <div class="util-kv-item"><div class="util-kv-label">Day of Month (1-31)</div><div class="mono">${kernel.escapeHtml(res.fields.dom.raw)}</div></div>
                <div class="util-kv-item"><div class="util-kv-label">Month (1-12)</div><div class="mono">${kernel.escapeHtml(res.fields.month.raw)}</div></div>
                <div class="util-kv-item"><div class="util-kv-label">Day of Week (0-6)</div><div class="mono">${kernel.escapeHtml(res.fields.dow.raw)}</div></div>
              </div>
            </div>

            <div class="card" style="margin-top:14px">
              <div class="card-header">
                <h2 class="card-title">Next ${res.nextRuns.length} Scheduled Runs (Local Time)</h2>
              </div>
              ${res.nextRuns.length === 0
                ? '<div class="muted">No matching execution dates within the next 8 years.</div>'
                : `<div class="dash-list">
                    ${res.nextRuns.map((dt, i) => `
                      <div class="dash-row">
                        <span class="mono muted">#${i + 1}</span>
                        <span class="mono" style="flex:1">${kernel.escapeHtml(dt.toLocaleString())}</span>
                        <span class="mono muted" style="font-size:11.5px">${kernel.escapeHtml(dt.toISOString())}</span>
                      </div>
                    `).join('')}
                  </div>`
              }
            </div>
          `;
          output.querySelector('#cron-copy-expr')?.addEventListener('click', () => {
            kernel.copyText(res.expression, `Copied: ${res.expression}`);
          });
        } catch (err) {
          output.innerHTML = `<div class="alert alert-danger">${kernel.escapeHtml(err.message)}</div>`;
        }
      };

      input.addEventListener('input', update);
      pane.querySelectorAll('[data-cron-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          input.value = btn.dataset.cronPreset;
          update();
        });
      });

      update();
    },

    // --- Tab 3: Strong Password Generator + Recent 20 History ---
    renderPasswordTool() {
      const { kernel, storage } = this._ctx;
      const pane = this._container.querySelector('#util-pane');

      pane.innerHTML = `
        <div class="card">
          <div class="pwd-output-box">
            <input id="pwd-current" class="input mono pwd-display-input" type="text" readonly placeholder="Click Generate to create a strong password">
            <button id="pwd-copy-btn" class="btn btn-secondary" type="button">Copy</button>
            <button id="pwd-gen-btn" class="btn btn-primary" type="button">Generate</button>
          </div>
          <div id="pwd-strength-meta" class="muted mono" style="font-size:12px;margin-top:8px"></div>

          <div class="form-grid" style="margin-top:14px">
            <div class="form-field">
              <label for="pwd-length-range">Length: <strong id="pwd-length-val" class="mono">20</strong> chars</label>
              <div style="display:flex;gap:8px;align-items:center">
                <input id="pwd-length-range" type="range" min="8" max="128" value="20" style="flex:1">
                <input id="pwd-length-num" class="input mono" type="number" min="8" max="128" value="20" style="width:74px">
              </div>
            </div>
            <div class="form-field">
              <label for="pwd-symbols-custom">Special Symbols Set</label>
              <input id="pwd-symbols-custom" class="input mono" type="text" value="${kernel.escapeHtml(DEFAULT_SYMBOLS)}">
            </div>
          </div>

          <div class="toolbar" style="margin-top:12px;gap:12px">
            <label class="util-check"><input id="pwd-opt-upper" type="checkbox" checked> Uppercase (A-Z)</label>
            <label class="util-check"><input id="pwd-opt-lower" type="checkbox" checked> Lowercase (a-z)</label>
            <label class="util-check"><input id="pwd-opt-digits" type="checkbox" checked> Numbers (0-9)</label>
            <label class="util-check"><input id="pwd-opt-symbols" type="checkbox" checked> Symbols</label>
            <label class="util-check"><input id="pwd-opt-noambig" type="checkbox"> Exclude Ambiguous (0O1lI)</label>
          </div>
        </div>

        <div class="card" style="margin-top:14px">
          <div class="card-header">
            <div>
              <h2 class="card-title">Recent Generated Passwords (Last 20)</h2>
              <div class="muted" style="font-size:11.5px">Stored locally in workspace <code>data.json</code> &bull; Masked by default</div>
            </div>
            <button id="pwd-clear-history" class="btn btn-xs btn-danger" type="button">Clear History</button>
          </div>
          <div id="pwd-history-list" class="dash-list"></div>
        </div>
      `;

      const rangeEl = pane.querySelector('#pwd-length-range');
      const numEl = pane.querySelector('#pwd-length-num');
      const lenValEl = pane.querySelector('#pwd-length-val');
      const currentEl = pane.querySelector('#pwd-current');
      const metaEl = pane.querySelector('#pwd-strength-meta');

      const syncLength = (val) => {
        const clamped = Math.max(8, Math.min(128, Number(val) || 20));
        rangeEl.value = clamped;
        numEl.value = clamped;
        lenValEl.textContent = clamped;
      };

      rangeEl.addEventListener('input', () => syncLength(rangeEl.value));
      numEl.addEventListener('input', () => syncLength(numEl.value));

      const doGenerate = () => {
        try {
          const res = generateStrongPassword({
            length: Number(numEl.value),
            upper: pane.querySelector('#pwd-opt-upper').checked,
            lower: pane.querySelector('#pwd-opt-lower').checked,
            digits: pane.querySelector('#pwd-opt-digits').checked,
            symbols: pane.querySelector('#pwd-opt-symbols').checked,
            excludeAmbiguous: pane.querySelector('#pwd-opt-noambig').checked,
            customSymbols: pane.querySelector('#pwd-symbols-custom').value
          });
          currentEl.value = res.value;
          const label = res.entropyBits >= 100 ? 'Very Strong' : res.entropyBits >= 72 ? 'Strong' : res.entropyBits >= 50 ? 'Moderate' : 'Weak';
          metaEl.textContent = `${label} • ~${res.entropyBits} bits entropy • ${res.length} chars • pool ${res.poolSize}`;
          storage.addPasswordHistory({
            value: res.value,
            length: res.length,
            entropyBits: res.entropyBits
          });
          this.renderPasswordHistory();
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      };

      pane.querySelector('#pwd-gen-btn').addEventListener('click', doGenerate);
      pane.querySelector('#pwd-copy-btn').addEventListener('click', () => {
        if (!currentEl.value) return;
        kernel.copyText(currentEl.value, 'Password copied to clipboard');
      });
      pane.querySelector('#pwd-clear-history').addEventListener('click', () => {
        if (storage.getPasswordHistory().length === 0) return;
        if (confirm('Clear all recent generated passwords from history?')) {
          this._revealedPwdIds.clear();
          storage.clearPasswordHistory();
          this.renderPasswordHistory();
          kernel.toast('Password history cleared', 'info');
        }
      });

      this.renderPasswordHistory();
    },

    renderPasswordHistory() {
      const listEl = this._container?.querySelector('#pwd-history-list');
      if (!listEl) return;
      const { kernel, storage } = this._ctx;

      if (storage.isVaultEnabled() && !storage.isVaultUnlocked()) {
        listEl.innerHTML = `
          <div class="dash-row">
            <div class="dash-row-main">
              <div class="dash-row-title">Encrypted Password History Locked</div>
              <div class="dash-row-meta">Unlock the Master Password Vault to view or record generated passwords.</div>
            </div>
            <button type="button" class="btn btn-xs btn-primary" id="pwd-unlock-vault-btn">Unlock Vault</button>
          </div>
        `;
        listEl.querySelector('#pwd-unlock-vault-btn')?.addEventListener('click', () => {
          kernel.openVaultModal(() => this.renderPasswordHistory());
        });
        return;
      }

      const history = storage.getPasswordHistory();

      if (history.length === 0) {
        listEl.innerHTML = '<div class="muted" style="font-size:12.5px;padding:8px 0">No generated passwords recorded yet. Click Generate above.</div>';
        return;
      }

      listEl.innerHTML = '';
      history.forEach((item, idx) => {
        const revealed = this._revealedPwdIds.has(item.id);
        const masked = '•'.repeat(Math.min(24, item.length || 12));
        const row = document.createElement('div');
        row.className = 'dash-row';
        row.innerHTML = `
          <span class="mono muted" style="width:24px">#${idx + 1}</span>
          <div class="dash-row-main">
            <div class="dash-row-title mono">${kernel.escapeHtml(revealed ? item.value : masked)}</div>
            <div class="dash-row-meta">${item.length} chars &bull; ~${item.entropyBits} bits &bull; ${new Date(item.createdAt).toLocaleString()}</div>
          </div>
          <div class="ssh-actions">
            <button type="button" class="btn btn-xs" data-pwd-toggle>${revealed ? 'Hide' : 'Show'}</button>
            <button type="button" class="btn btn-xs btn-primary" data-pwd-copy>Copy</button>
          </div>
        `;
        row.querySelector('[data-pwd-toggle]').addEventListener('click', () => {
          if (this._revealedPwdIds.has(item.id)) this._revealedPwdIds.delete(item.id);
          else this._revealedPwdIds.add(item.id);
          this.renderPasswordHistory();
        });
        row.querySelector('[data-pwd-copy]').addEventListener('click', () => {
          kernel.copyText(item.value, `Copied password #${idx + 1}`);
        });
        listEl.appendChild(row);
      });
    },

    // --- Tab 4: YAML Format Checker ---
    renderYamlTool() {
      const { kernel } = this._ctx;
      const pane = this._container.querySelector('#util-pane');
      pane.innerHTML = `
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">YAML Syntax &amp; Lint Checker</h2>
            <div class="toolbar">
              <button id="yaml-sample-btn" class="btn btn-xs" type="button">Load Sample K8s YAML</button>
              <button id="yaml-trim-btn" class="btn btn-xs" type="button">Trim Trailing Spaces</button>
              <button id="yaml-copy-btn" class="btn btn-xs" type="button">Copy YAML</button>
            </div>
          </div>
          <textarea id="yaml-input" class="textarea mono" rows="13" spellcheck="false" placeholder="Paste docker-compose.yml, Kubernetes manifest, or Ansible playbook here...">${kernel.escapeHtml(SAMPLE_K8S_YAML)}</textarea>
        </div>
        <div id="yaml-output" style="margin-top:14px"></div>
      `;

      const ta = pane.querySelector('#yaml-input');
      const output = pane.querySelector('#yaml-output');

      const update = () => {
        const res = validateYaml(ta.value);
        const statusHtml = res.valid
          ? `<div class="yaml-status yaml-valid"><strong>Valid YAML</strong> &bull; ${res.stats.lines} lines &bull; ${res.stats.documents} doc(s) &bull; ${res.stats.keys} keys${res.warnings.length ? ` &bull; ${res.warnings.length} warning(s)` : ''}</div>`
          : `<div class="yaml-status yaml-invalid"><strong>Invalid YAML</strong> &bull; ${res.errors.length} error(s)${res.warnings.length ? `, ${res.warnings.length} warning(s)` : ''}</div>`;

        const issuesHtml = [
          ...res.errors.map((e) => `
            <div class="dash-row yaml-issue-err">
              <span class="tag tag-p1">ERROR</span>
              <span class="mono" style="width:76px">L${e.line}:C${e.col}</span>
              <span style="flex:1">${kernel.escapeHtml(e.message)}</span>
            </div>
          `),
          ...res.warnings.map((w) => `
            <div class="dash-row">
              <span class="tag tag-p2">WARN</span>
              <span class="mono" style="width:76px">L${w.line}:C${w.col}</span>
              <span style="flex:1">${kernel.escapeHtml(w.message)}</span>
            </div>
          `)
        ].join('');

        output.innerHTML = `
          <div class="card">
            ${statusHtml}
            ${issuesHtml ? `<div class="dash-list" style="margin-top:10px">${issuesHtml}</div>` : ''}
          </div>
        `;
      };

      ta.addEventListener('input', update);
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = ta.selectionStart;
          const end = ta.selectionEnd;
          ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(end);
          ta.selectionStart = s + 2;
          ta.selectionEnd = s + 2;
          update();
        }
      });

      pane.querySelector('#yaml-sample-btn').addEventListener('click', () => {
        ta.value = SAMPLE_K8S_YAML;
        update();
      });
      pane.querySelector('#yaml-trim-btn').addEventListener('click', () => {
        ta.value = ta.value.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
        update();
        kernel.toast('Trimmed trailing whitespace', 'success');
      });
      pane.querySelector('#yaml-copy-btn').addEventListener('click', () => {
        kernel.copyText(ta.value, 'YAML copied to clipboard');
      });

      update();
    }
  });
})();
