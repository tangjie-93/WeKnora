/* Swagger UI 5.36.0 plugin. Credentials live only in the current page's memory. */
(function () {
  "use strict";

  window.WeKnoraSwaggerAuthPlugin = function (config) {
    return function (system) {
      const React = system.React;
      const h = React.createElement;
      const views = new Set();
      const NETWORK_ERROR = "登录未完成，请检查网络或稍后重试。";
      const RESPONSE_ERROR = "登录响应异常，请稍后重试。";
      let epoch = 0;
      let controller = null;
      let timer = null;

      function invalidateAttempt() {
        epoch += 1;
        if (controller) controller.abort();
        controller = null;
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        views.forEach((view) => {
          view.clearSecrets();
          view.busy = false;
          if (view.mounted) view.setState({ busy: false, message: "" });
        });
      }

      function validToken(value) {
        return typeof value === "string" && value.length > 0 &&
          !/[\s\p{C}]/u.test(value) && new TextEncoder().encode(value).length <= 4096;
      }

      function loginEndpoint() {
        const path = config.loginUrl;
        if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
          throw new Error("Invalid login configuration");
        }
        const url = new URL(path, window.location.origin);
        if (url.origin !== window.location.origin || url.username || url.password ||
            url.search || url.hash || url.pathname !== path) {
          throw new Error("Invalid login configuration");
        }
        return url.href;
      }

      function failureMessage(status) {
        switch (status) {
          case 400: return "输入不合法，请检查邮箱和密码。";
          case 401: return "邮箱或密码错误。";
          case 403: return "当前账户无法授权。";
          case 429: return "请求过多，请稍后重试。";
          case 500:
          case 503: return "登录服务暂不可用，请稍后重试。";
          default: return RESPONSE_ERROR;
        }
      }

      function installBearer(view, token) {
        const schema = view.props.definitions.get("BearerAuth").toJS();
        view.props.authActions.authorize({
          BearerAuth: { name: "BearerAuth", schema: schema, value: token }
        });
      }

      // These immutable copies are only component props, never the wire request/state.
      function redactRequest(request) {
        if (!request) return request;
        if (typeof request.get === "function" && typeof request.set === "function") {
          const headers = request.get("headers");
          if (!headers) return request;
          return request.set("headers", headers.map((value, key) =>
            String(key).toLowerCase() === "authorization" ? "Bearer [redacted]" : value));
        }
        const headers = Object.assign({}, request.headers);
        Object.keys(headers).forEach((key) => {
          if (key.toLowerCase() === "authorization") headers[key] = "Bearer [redacted]";
        });
        return Object.assign({}, request, { headers: headers });
      }

      class SwaggerLoginAuths extends React.Component {
        constructor(props) {
          super(props);
          this.state = { busy: false, message: "" };
          this.busy = false;
          this.mounted = false;
          this.email = null;
          this.password = null;
          this.manualToken = null;
        }

        componentDidMount() {
          this.mounted = true;
          views.add(this);
        }

        componentWillUnmount() {
          this.mounted = false;
          this.clearSecrets();
          views.delete(this);
          invalidateAttempt();
        }

        clearSecrets() {
          if (this.password) this.password.value = "";
          if (this.manualToken) this.manualToken.value = "";
        }

        current(attempt) {
          return this.mounted && epoch === attempt;
        }

        async submit(event) {
          event.preventDefault();
          if (this.busy) return;
          if (!this.email.value || !this.password.value) {
            this.setState({ message: "请填写邮箱和密码。" });
            return;
          }
          // Capture only the strict login body, then immediately clear the password input.
          let body = JSON.stringify({ email: this.email.value, password: this.password.value });
          this.revoke();
          this.busy = true; // Synchronous guard; React updates alone cannot prevent double submits.
          this.setState({ busy: true, message: "" });
          const attempt = epoch;
          controller = new AbortController();
          const signal = controller.signal;
          timer = window.setTimeout(() => {
            if (!this.current(attempt)) return;
            invalidateAttempt();
            this.setState({ message: "登录等待超时，请稍后重试。服务器可能已建立会话。" });
          }, 10000);
          try {
            const response = await window.fetch(loginEndpoint(), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: body,
              mode: "same-origin",
              credentials: "omit",
              redirect: "error",
              cache: "no-store",
              signal: signal
            });
            body = null;
            if (!this.current(attempt)) return;
            if (response.status !== 200) {
              this.setState({ message: failureMessage(response.status) });
              return;
            }
            let payload;
            try {
              payload = await response.json();
            } catch (_) {
              if (this.current(attempt)) this.setState({ message: RESPONSE_ERROR });
              return;
            }
            if (!this.current(attempt)) return;
            if (!payload || payload.success !== true || !validToken(payload.token)) {
              this.setState({ message: RESPONSE_ERROR });
              return;
            }
            const token = payload.token;
            payload = null; // Never retain refresh_token, user projections, or response messages.
            installBearer(this, token);
          } catch (_) {
            if (this.current(attempt)) this.setState({ message: NETWORK_ERROR });
          } finally {
            body = null;
            // Old finally blocks must not clear the new attempt's controller, timer, or busy flag.
            if (this.current(attempt)) {
              if (timer !== null) window.clearTimeout(timer);
              timer = null;
              controller = null;
              this.busy = false;
              this.setState({ busy: false });
            }
          }
        }

        submitManual(event) {
          event.preventDefault();
          if (this.busy) return;
          const token = this.manualToken.value;
          this.clearSecrets();
          if (!validToken(token) || /^Bearer(?:\s|$)/i.test(token)) {
            this.setState({ message: "请输入有效访问令牌，不手写 Bearer 前缀（最多 4096 UTF-8 字节）。" });
            return;
          }
          installBearer(this, token);
        }

        revoke() {
          invalidateAttempt();
          if (this.props.authSelectors.authorized().get("BearerAuth")) {
            this.props.authActions.logout(["BearerAuth"]);
          }
        }

        render() {
          const authorized = !!this.props.authSelectors.authorized().get("BearerAuth");
          const busy = this.state.busy;
          const button = (text, onClick, extra) => h("button", Object.assign({
            type: "button", className: "btn modal-btn auth", onClick: onClick
          }, extra), text);
          const close = () => this.props.authActions.showDefinitions(false);
          return h("div", { className: "auth-container weknora-auth" },
            h("p", null, "登录后可调试受保护的接口，刷新页面会清除授权。"),
            authorized ? h(React.Fragment, null,
              h("p", { role: "status" }, "已授权（BearerAuth）"),
              h("div", { className: "auth-btn-wrapper" },
                button("切换账号", () => this.revoke()),
                button("撤销文档授权", () => this.revoke()),
                button("关闭", close))) : h(React.Fragment, null,
              h("form", { onSubmit: (event) => this.submit(event) },
                h("label", null, "邮箱",
                  h("input", { type: "email", name: "swagger-email", required: true,
                    autoComplete: "off", disabled: busy, ref: (node) => { this.email = node; } })),
                h("label", null, "密码",
                  h("input", { type: "password", name: "swagger-password", required: true,
                    autoComplete: "off", disabled: busy, ref: (node) => { this.password = node; } })),
                h("div", { className: "auth-btn-wrapper" },
                  button(busy ? "登录中…" : "登录并授权", undefined, { type: "submit", disabled: busy }),
                  button("关闭", close))),
              h("details", null,
                h("summary", null, "手动输入访问令牌（备选）"),
                h("form", { onSubmit: (event) => this.submitManual(event) },
                  h("label", null, "访问令牌（不手写 Bearer 前缀）",
                    h("input", { type: "password", name: "swagger-token", required: true,
                      autoComplete: "off", disabled: busy, ref: (node) => { this.manualToken = node; } })),
                  button("手动授权", undefined, { type: "submit", disabled: busy })))),
            h("p", { className: "weknora-auth__feedback", role: "status", "aria-live": "polite" }, this.state.message),
            h("p", { className: "weknora-auth__note" }, "撤销文档授权只清除当前文档的授权，不会注销服务器会话。"));
        }
      }

      const wrapSnippet = (Original) => (props) => h(Original,
        Object.assign({}, props, { request: redactRequest(props.request) }));

      return {
        wrapComponents: {
          auths: (Original) => (props) => {
            const schema = props.definitions.get("BearerAuth");
            if (!schema || schema.get("type") !== "http" || schema.get("scheme") !== "bearer") {
              return h(Original, props);
            }
            const remaining = props.definitions.delete("BearerAuth");
            return h(React.Fragment, null,
              h(SwaggerLoginAuths, props),
              remaining.size ? h(Original, Object.assign({}, props, { definitions: remaining })) : null);
          },
          curl: wrapSnippet,
          RequestSnippets: wrapSnippet
        },
        statePlugins: {
          auth: {
            wrapActions: {
              showDefinitions: (original) => (payload) => {
                if (payload === false) invalidateAttempt();
                return original(payload);
              },
              logout: (original) => (payload) => {
                if (payload && payload.includes("BearerAuth")) invalidateAttempt();
                return original(payload);
              },
              authorize: (original) => (payload) => {
                if (payload && Object.prototype.hasOwnProperty.call(payload, "BearerAuth")) {
                  invalidateAttempt();
                }
                return original(payload);
              }
            }
          }
        }
      };
    };
  };
})();
