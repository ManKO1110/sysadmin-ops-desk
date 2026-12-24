(() => {
  'use strict';

  /**
   * Zero-dependency, single-pass, XSS-safe offline Syntax Highlighter.
   * Supports SysAdmin languages: bash, powershell, yaml, json, sql, nginx,
   * python, dockerfile, javascript, markdown, and plain text.
   */

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function wrapToken(type, rawText) {
    const escaped = escapeHtml(rawText);
    return type ? `<span class="tok-${type}">${escaped}</span>` : escaped;
  }

  const SHELL_KEYWORDS = new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while',
    'until', 'case', 'esac', 'function', 'return', 'exit', 'break', 'continue',
    'export', 'local', 'readonly', 'declare', 'typeset', 'unset', 'set', 'shift',
    'source', 'sudo', 'time', 'trap', 'select'
  ]);

  const SHELL_BUILTINS = new Set([
    'ssh', 'scp', 'sftp', 'rsync', 'curl', 'wget', 'systemctl', 'service',
    'journalctl', 'docker', 'docker-compose', 'podman', 'kubectl', 'helm',
    'nginx', 'apachectl', 'openssl', 'certbot', 'git', 'grep', 'egrep', 'fgrep',
    'rg', 'awk', 'gawk', 'sed', 'cut', 'tr', 'sort', 'uniq', 'wc', 'head',
    'tail', 'cat', 'less', 'more', 'tee', 'xargs', 'find', 'locate', 'ls',
    'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'ln', 'chmod', 'chown',
    'chgrp', 'tar', 'gzip', 'gunzip', 'zip', 'unzip', 'xz', 'apt', 'apt-get',
    'dpkg', 'yum', 'dnf', 'rpm', 'apk', 'pacman', 'brew', 'pip', 'pip3', 'npm',
    'node', 'python', 'python3', 'go', 'ip', 'ifconfig', 'ss', 'netstat',
    'ping', 'dig', 'nslookup', 'host', 'traceroute', 'mtr', 'nc', 'ncat',
    'socat', 'tcpdump', 'ufw', 'iptables', 'nft', 'firewall-cmd', 'ps', 'top',
    'htop', 'lsof', 'fuser', 'kill', 'pkill', 'killall', 'nohup', 'tmux',
    'screen', 'df', 'du', 'free', 'lsblk', 'blkid', 'mount', 'umount', 'fdisk',
    'parted', 'lvdisplay', 'vgdisplay', 'pvdisplay', 'zfs', 'zpool', 'crontab',
    'uname', 'hostname', 'hostnamectl', 'timedatectl', 'useradd', 'usermod',
    'passwd', 'id', 'whoami', 'last', 'dmesg', 'sysctl', 'modprobe', 'psql',
    'mysql', 'mysqldump', 'pg_dump', 'redis-cli', 'etcdctl', 'vault', 'ansible',
    'ansible-playbook', 'terraform', 'jq', 'yq', 'echo', 'printf', 'read',
    'cd', 'pwd', 'test', 'eval', 'exec', 'wait', 'sleep', 'date', 'watch'
  ]);

  const POWERSHELL_KEYWORDS = new Set([
    'if', 'else', 'elseif', 'switch', 'foreach', 'for', 'while', 'do', 'until',
    'function', 'filter', 'param', 'begin', 'process', 'end', 'return', 'break',
    'continue', 'throw', 'try', 'catch', 'finally', 'trap', 'class', 'enum',
    'using', 'in', '-eq', '-ne', '-gt', '-ge', '-lt', '-le', '-like', '-notlike',
    '-match', '-notmatch', '-contains', '-notcontains', '-in', '-notin', '-and',
    '-or', '-not', '-replace', '-split', '-join', '-is', '-as'
  ]);

  const SQL_KEYWORDS = new Set([
    'select', 'from', 'where', 'join', 'inner', 'left', 'right', 'full', 'outer',
    'cross', 'on', 'using', 'group', 'by', 'having', 'order', 'asc', 'desc',
    'limit', 'offset', 'top', 'distinct', 'as', 'into', 'insert', 'values',
    'update', 'set', 'delete', 'truncate', 'create', 'alter', 'drop', 'table',
    'view', 'index', 'database', 'schema', 'primary', 'foreign', 'key',
    'references', 'constraint', 'unique', 'check', 'default', 'not', 'null',
    'and', 'or', 'in', 'exists', 'between', 'like', 'ilike', 'is', 'case',
    'when', 'then', 'else', 'end', 'union', 'all', 'with', 'recursive', 'begin',
    'commit', 'rollback', 'transaction', 'grant', 'revoke', 'explain', 'analyze',
    'vacuum', 'returning', 'conflict', 'nothing'
  ]);

  const SQL_BUILTINS = new Set([
    'count', 'sum', 'avg', 'min', 'max', 'coalesce', 'nullif', 'cast', 'concat',
    'now', 'current_timestamp', 'current_date', 'date_trunc', 'extract',
    'lower', 'upper', 'trim', 'substring', 'replace', 'round', 'row_number',
    'rank', 'dense_rank', 'over', 'partition', 'jsonb_build_object', 'array_agg'
  ]);

  const PYTHON_KEYWORDS = new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
    'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
    'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass',
    'raise', 'return', 'try', 'while', 'with', 'yield'
  ]);

  const PYTHON_BUILTINS = new Set([
    'print', 'len', 'range', 'enumerate', 'zip', 'map', 'filter', 'sorted',
    'list', 'dict', 'set', 'tuple', 'str', 'int', 'float', 'bool', 'open',
    'isinstance', 'getattr', 'setattr', 'hasattr', 'super', 'type', 'Exception'
  ]);

  const JS_KEYWORDS = new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends',
    'finally', 'for', 'from', 'function', 'if', 'import', 'in', 'instanceof',
    'let', 'new', 'of', 'return', 'static', 'super', 'switch', 'this', 'throw',
    'try', 'typeof', 'var', 'void', 'while', 'with', 'yield'
  ]);

  const JS_BUILTINS = new Set([
    'console', 'JSON', 'Math', 'Date', 'Promise', 'Array', 'Object', 'String',
    'Number', 'Boolean', 'Map', 'Set', 'RegExp', 'Error', 'fetch', 'URL',
    'process', 'Buffer', 'require', 'module', 'window', 'document'
  ]);

  const NGINX_KEYWORDS = new Set([
    'http', 'server', 'location', 'upstream', 'events', 'stream', 'map', 'geo',
    'types', 'if', 'limit_except'
  ]);

  const NGINX_BUILTINS = new Set([
    'listen', 'server_name', 'root', 'index', 'include', 'proxy_pass',
    'proxy_set_header', 'proxy_http_version', 'proxy_read_timeout',
    'proxy_connect_timeout', 'proxy_buffering', 'fastcgi_pass', 'fastcgi_param',
    'try_files', 'return', 'rewrite', 'add_header', 'expires', 'gzip',
    'gzip_types', 'client_max_body_size', 'keepalive_timeout', 'access_log',
    'error_log', 'ssl_certificate', 'ssl_certificate_key', 'ssl_protocols',
    'ssl_ciphers', 'ssl_prefer_server_ciphers', 'allow', 'deny', ' internal',
    'error_page', 'default_type', 'sendfile', 'tcp_nopush', 'worker_processes',
    'worker_connections'
  ]);

  const DOCKER_KEYWORDS = new Set([
    'from', 'as', 'run', 'cmd', 'label', 'maintainer', 'expose', 'env', 'add',
    'copy', 'entrypoint', 'volume', 'user', 'workdir', 'arg', 'onbuild',
    'stopsignal', 'healthcheck', 'shell'
  ]);

  const LITERAL_ATOMS = new Set([
    'true', 'false', 'null', 'none', 'yes', 'no', 'on', 'off', 'nan', 'infinity'
  ]);

  const IPV4_CIDR_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?(?::\d{1,5})?\b/;
  const NUMBER_RE = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?:[kKmMgGtTpP][bB]?|[sSmMhHdD]|ms|%)?(?=$|[^\w.])/;

  function normalizeLanguage(lang) {
    const raw = String(lang || '').trim().toLowerCase();
    if (!raw) return 'bash';
    if (raw === 'sh' || raw === 'zsh' || raw === 'shell' || raw === 'console') return 'bash';
    if (raw === 'ps1' || raw === 'pwsh') return 'powershell';
    if (raw === 'yml') return 'yaml';
    if (raw === 'py') return 'python';
    if (raw === 'js' || raw === 'ts' || raw === 'mjs' || raw === 'cjs') return 'javascript';
    if (raw === 'docker') return 'dockerfile';
    if (raw === 'conf' || raw === 'haproxy' || raw === 'ini') return 'nginx';
    if (raw === 'md') return 'markdown';
    if (raw === 'plain' || raw === 'txt') return 'text';
    return raw;
  }

  function scanQuoted(src, pos, quoteChar, allowDoubleQuoteEscape = false) {
    let i = pos + 1;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\\' && quoteChar !== "'") {
        i += 2;
        continue;
      }
      if (ch === '\\' && quoteChar === "'" && !allowDoubleQuoteEscape) {
        i += 2;
        continue;
      }
      if (ch === quoteChar) {
        if (allowDoubleQuoteEscape && src[i + 1] === quoteChar) {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i += 1;
    }
    return src.length;
  }

  function highlightMarkdown(src) {
    const lines = src.split('\n');
    const out = [];
    let inFrontmatter = false;
    let inFence = false;
    let fenceLang = 'bash';
    let fenceBuf = [];

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (idx === 0 && line.trim() === '---') {
        inFrontmatter = true;
        out.push(wrapToken('operator', line));
        continue;
      }
      if (inFrontmatter) {
        if (line.trim() === '---') {
          inFrontmatter = false;
          out.push(wrapToken('operator', line));
        } else {
          out.push(highlightGeneric(line, 'yaml'));
        }
        continue;
      }

      const fenceOpen = !inFence && line.match(/^(`{3,})([a-zA-Z0-9_-]*)(.*)$/);
      if (fenceOpen) {
        inFence = fenceOpen[1];
        fenceLang = fenceOpen[2] || 'text';
        fenceBuf = [];
        out.push(
          wrapToken('operator', fenceOpen[1]) +
          wrapToken('keyword', fenceOpen[2]) +
          escapeHtml(fenceOpen[3])
        );
        continue;
      }

      if (inFence) {
        if (line.trim() === inFence || (line.startsWith(inFence) && line.trim().replace(/`/g, '') === '')) {
          if (fenceBuf.length > 0) {
            out.push(highlight(fenceBuf.join('\n'), fenceLang));
          }
          inFence = false;
          fenceBuf = [];
          out.push(wrapToken('operator', line));
        } else {
          fenceBuf.push(line);
        }
        continue;
      }

      if (/^#{1,6}\s/.test(line)) {
        out.push(wrapToken('keyword', line));
      } else if (/^\s*>\s?/.test(line)) {
        out.push(wrapToken('comment', line));
      } else {
        out.push(escapeHtml(line));
      }
    }

    if (inFence && fenceBuf.length > 0) {
      out.push(highlight(fenceBuf.join('\n'), fenceLang));
    }
    return out.join('\n');
  }

  function highlightGeneric(src, lang) {
    let out = '';
    let i = 0;
    const len = src.length;
    let atLineStart = true;

    const usesHashComment = (
      lang === 'bash' || lang === 'powershell' || lang === 'yaml' ||
      lang === 'nginx' || lang === 'python' || lang === 'dockerfile'
    );
    const usesSlashComment = (lang === 'javascript' || lang === 'json');
    const usesSqlComment = (lang === 'sql');

    while (i < len) {
      const ch = src[i];
      const next = src[i + 1] || '';
      const rest = src.slice(i);

      // Newline tracking
      if (ch === '\n') {
        out += '\n';
        i += 1;
        atLineStart = true;
        continue;
      }

      // Whitespace
      if (ch === ' ' || ch === '\t' || ch === '\r') {
        let end = i + 1;
        while (end < len && (src[end] === ' ' || src[end] === '\t' || src[end] === '\r')) end += 1;
        out += escapeHtml(src.slice(i, end));
        i = end;
        continue;
      }

      // Dockerfile leading instruction at start of line
      if (lang === 'dockerfile' && atLineStart) {
        const dfMatch = rest.match(/^([A-Za-z]+)(?=\s|$)/);
        if (dfMatch && DOCKER_KEYWORDS.has(dfMatch[1].toLowerCase())) {
          out += wrapToken('keyword', dfMatch[1]);
          i += dfMatch[1].length;
          atLineStart = false;
          continue;
        }
      }

      // YAML key at line start (or after "- " list dash)
      if (lang === 'yaml' && atLineStart) {
        const dashKey = rest.match(/^(-\s+)([A-Za-z0-9_.-]+)(\s*:)/);
        if (dashKey) {
          out += wrapToken('operator', dashKey[1]) + wrapToken('key', dashKey[2]) + wrapToken('operator', dashKey[3]);
          i += dashKey[0].length;
          atLineStart = false;
          continue;
        }
        const yamlKey = rest.match(/^([A-Za-z0-9_./-]+)(\s*:)(?=\s|$)/);
        if (yamlKey) {
          out += wrapToken('key', yamlKey[1]) + wrapToken('operator', yamlKey[2]);
          i += yamlKey[0].length;
          atLineStart = false;
          continue;
        }
      }

      // PowerShell block comment <# ... #>
      if (lang === 'powershell' && ch === '<' && next === '#') {
        const closeIdx = src.indexOf('#>', i + 2);
        const end = closeIdx >= 0 ? closeIdx + 2 : len;
        out += wrapToken('comment', src.slice(i, end));
        i = end;
        atLineStart = false;
        continue;
      }

      // C-style // and /* ... */ comments
      if (usesSlashComment && ch === '/' && next === '/') {
        const nl = src.indexOf('\n', i + 2);
        const end = nl >= 0 ? nl : len;
        out += wrapToken('comment', src.slice(i, end));
        i = end;
        atLineStart = false;
        continue;
      }
      if ((usesSlashComment || usesSqlComment) && ch === '/' && next === '*') {
        const closeIdx = src.indexOf('*/', i + 2);
        const end = closeIdx >= 0 ? closeIdx + 2 : len;
        out += wrapToken('comment', src.slice(i, end));
        i = end;
        atLineStart = false;
        continue;
      }

      // SQL -- comment
      if (usesSqlComment && ch === '-' && next === '-') {
        const nl = src.indexOf('\n', i + 2);
        const end = nl >= 0 ? nl : len;
        out += wrapToken('comment', src.slice(i, end));
        i = end;
        atLineStart = false;
        continue;
      }

      // Hash # comment (only at start of line or after whitespace/delimiter so URLs & ${#var} stay intact)
      if (usesHashComment && ch === '#') {
        const prev = i > 0 ? src[i - 1] : '\n';
        if (atLineStart || prev === ' ' || prev === '\t' || prev === ';' || prev === '|' || prev === '(') {
          const nl = src.indexOf('\n', i + 1);
          const end = nl >= 0 ? nl : len;
          out += wrapToken('comment', src.slice(i, end));
          i = end;
          atLineStart = false;
          continue;
        }
      }

      // Python triple-quoted strings
      if (lang === 'python' && ((ch === '"' && src.slice(i, i + 3) === '"""') || (ch === "'" && src.slice(i, i + 3) === "'''"))) {
        const delim = src.slice(i, i + 3);
        const closeIdx = src.indexOf(delim, i + 3);
        const end = closeIdx >= 0 ? closeIdx + 3 : len;
        out += wrapToken('string', src.slice(i, end));
        i = end;
        atLineStart = false;
        continue;
      }

      // Template variables {{ ... }} (Docker --format, Go templates, Ansible)
      if (ch === '{' && next === '{') {
        const closeIdx = src.indexOf('}}', i + 2);
        if (closeIdx >= 0 && closeIdx - i < 120) {
          out += wrapToken('var', src.slice(i, closeIdx + 2));
          i = closeIdx + 2;
          atLineStart = false;
          continue;
        }
      }

      // Quoted strings ("...", '...', `...`) + JSON/JS object keys
      if (ch === '"' || ch === "'" || (ch === '`' && (lang === 'bash' || lang === 'javascript'))) {
        const doubleEscape = (ch === "'" && (lang === 'sql' || lang === 'powershell'));
        const end = scanQuoted(src, i, ch, doubleEscape);
        const literal = src.slice(i, end);
        if (ch === '"' && (lang === 'json' || lang === 'javascript')) {
          const afterStr = src.slice(end);
          if (/^\s*:/.test(afterStr)) {
            out += wrapToken('key', literal);
            i = end;
            atLineStart = false;
            continue;
          }
        }
        out += wrapToken('string', literal);
        i = end;
        atLineStart = false;
        continue;
      }

      // Shell / PowerShell / Nginx / Dockerfile variables ($VAR, ${VAR}, $(...), $env:PATH)
      if (ch === '$' && (lang === 'bash' || lang === 'powershell' || lang === 'nginx' || lang === 'dockerfile' || lang === 'yaml')) {
        if (next === '{') {
          const closeBrace = src.indexOf('}', i + 2);
          if (closeBrace >= 0 && closeBrace - i < 120) {
            out += wrapToken('var', src.slice(i, closeBrace + 1));
            i = closeBrace + 1;
            atLineStart = false;
            continue;
          }
        }
        const varMatch = rest.match(/^\$(?:[A-Za-z_][\w:]*|[0-9@#?*!$-])/);
        if (varMatch) {
          if (lang === 'powershell' && LITERAL_ATOMS.has(varMatch[0].slice(1).toLowerCase())) {
            out += wrapToken('number', varMatch[0]);
          } else {
            out += wrapToken('var', varMatch[0]);
          }
          i += varMatch[0].length;
          atLineStart = false;
          continue;
        }
      }

      // SQL @variable or Python @decorator
      if (ch === '@' && (lang === 'sql' || lang === 'python')) {
        const atMatch = rest.match(/^@@?[A-Za-z_][\w.]*/);
        if (atMatch) {
          out += wrapToken(lang === 'python' ? 'key' : 'var', atMatch[0]);
          i += atMatch[0].length;
          atLineStart = false;
          continue;
        }
      }

      // CLI flags (-p, --format, -ExecutionPolicy) in shell/powershell/dockerfile
      if (ch === '-' && (lang === 'bash' || lang === 'powershell' || lang === 'dockerfile')) {
        const prev = i > 0 ? src[i - 1] : ' ';
        if (prev === ' ' || prev === '\t' || prev === '\n' || prev === '(' || prev === '|' || prev === ';') {
          const flagMatch = rest.match(/^--?[A-Za-z0-9][\w-]*/);
          if (flagMatch) {
            if (lang === 'powershell' && POWERSHELL_KEYWORDS.has(flagMatch[0].toLowerCase())) {
              out += wrapToken('operator', flagMatch[0]);
            } else {
              out += wrapToken('flag', flagMatch[0]);
            }
            i += flagMatch[0].length;
            atLineStart = false;
            continue;
          }
        }
      }

      // IPv4 / CIDR / IP:Port literals (e.g. 10.0.1.10/24, 127.0.0.1:8080)
      if (ch >= '0' && ch <= '9') {
        const prev = i > 0 ? src[i - 1] : ' ';
        if (!/[A-Za-z0-9_]/.test(prev)) {
          const ipMatch = rest.match(IPV4_CIDR_RE);
          if (ipMatch) {
            out += wrapToken('number', ipMatch[0]);
            i += ipMatch[0].length;
            atLineStart = false;
            continue;
          }
          const numMatch = rest.match(NUMBER_RE);
          if (numMatch) {
            out += wrapToken('number', numMatch[0]);
            i += numMatch[0].length;
            atLineStart = false;
            continue;
          }
        }
      }

      // Shell redirect operators like 2>&1
      if ((lang === 'bash' || lang === 'dockerfile') && (ch === '1' || ch === '2') && rest.startsWith(`${ch}>&`)) {
        const redir = rest.match(/^[12]>&[12]/);
        if (redir) {
          out += wrapToken('operator', redir[0]);
          i += redir[0].length;
          atLineStart = false;
          continue;
        }
      }

      // Multi-char & single-char operators
      const opMatch = rest.match(/^(?:\|\||&&|>>|<<|===|!==|==|!=|<=|>=|=>|::|[|&;><=])/);
      if (opMatch) {
        out += wrapToken('operator', opMatch[0]);
        i += opMatch[0].length;
        atLineStart = false;
        continue;
      }

      // Identifiers, keywords, commands, PowerShell Verb-Noun cmdlets
      const wordMatch = rest.match(/^[A-Za-z_][A-Za-z0-9_-]*/);
      if (wordMatch) {
        let word = wordMatch[0];
        // For languages where '-' is subtraction rather than part of identifier, trim at '-'
        if ((lang === 'sql' || lang === 'python' || lang === 'javascript' || lang === 'json') && word.includes('-')) {
          word = word.split('-')[0];
        }
        const lower = word.toLowerCase();
        let tokType = null;

        if (LITERAL_ATOMS.has(lower) && (lang === 'json' || lang === 'yaml' || lang === 'javascript' || lang === 'python' || lang === 'sql' || lang === 'nginx')) {
          tokType = 'number';
        } else if (lang === 'bash' || lang === 'dockerfile') {
          if (SHELL_KEYWORDS.has(word)) tokType = 'keyword';
          else if (SHELL_BUILTINS.has(word)) tokType = 'builtin';
          else if (/^[A-Z_][A-Z0-9_]*$/.test(word) && src[i + word.length] === '=') tokType = 'var';
        } else if (lang === 'powershell') {
          if (POWERSHELL_KEYWORDS.has(lower)) tokType = 'keyword';
          else if (/^[A-Za-z]+-[A-Za-z0-9]+$/.test(word) || SHELL_BUILTINS.has(lower)) tokType = 'builtin';
        } else if (lang === 'sql') {
          if (SQL_KEYWORDS.has(lower)) tokType = 'keyword';
          else if (SQL_BUILTINS.has(lower)) tokType = 'builtin';
        } else if (lang === 'python') {
          if (PYTHON_KEYWORDS.has(word)) tokType = 'keyword';
          else if (PYTHON_BUILTINS.has(word)) tokType = 'builtin';
        } else if (lang === 'javascript') {
          if (JS_KEYWORDS.has(word)) tokType = 'keyword';
          else if (JS_BUILTINS.has(word)) tokType = 'builtin';
          else if (/^\s*:/.test(src.slice(i + word.length))) tokType = 'key';
        } else if (lang === 'nginx') {
          if (NGINX_KEYWORDS.has(word)) tokType = 'keyword';
          else if (NGINX_BUILTINS.has(word)) tokType = 'builtin';
        }

        out += wrapToken(tokType, word);
        i += word.length;
        atLineStart = false;
        continue;
      }

      // Fallback single character
      out += escapeHtml(ch);
      i += 1;
      atLineStart = false;
    }

    return out;
  }

  function highlight(code, language = 'bash') {
    const src = String(code ?? '');
    if (!src) return '';
    const lang = normalizeLanguage(language);
    if (lang === 'text') {
      return escapeHtml(src);
    }
    if (lang === 'markdown') {
      return highlightMarkdown(src);
    }
    return highlightGeneric(src, lang);
  }

  window.SyntaxHighlighter = {
    highlight,
    normalizeLanguage
  };
})();
