package dev.nuvora.code.mobile;

import android.app.Activity;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private String origin = "", core = "daily", thread = "", pendingText = "", pendingRequest = "", challenge = "";
    private volatile String token = "";
    private LinearLayout page;
    private TextView status;
    private boolean busy;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        origin = getPreferences(MODE_PRIVATE).getString("origin", "");
        showLogin();
    }
    @Override protected void onDestroy() {
        token = "";
        network.shutdownNow();
        super.onDestroy();
    }

    private void screen(String title) {
        ScrollView scroll = new ScrollView(this);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        int inset = (int)(20 * getResources().getDisplayMetrics().density);
        page.setPadding(inset, inset, inset, inset);
        scroll.setClipToPadding(false);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            scroll.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets system = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                    | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
                view.setPadding(system.left, system.top, system.right, system.bottom);
                return insets;
            });
        }
        scroll.addView(page);
        setContentView(scroll);
        TextView heading = label(title);
        heading.setTextSize(26);
        status = label("");
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    }
    private TextView label(String text) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(16);
        page.addView(view);
        return view;
    }
    private EditText input(String hint, int type) {
        EditText view = new EditText(this);
        view.setHint(hint);
        view.setContentDescription(hint);
        view.setInputType(type);
        page.addView(view);
        return view;
    }
    private Button button(String title, Runnable action) {
        Button view = new Button(this);
        view.setText(title);
        view.setOnClickListener(v -> { if (!busy) action.run(); });
        page.addView(view);
        return view;
    }
    private String value(EditText field) { return field.getText().toString(); }
    private void showLogin() {
        screen("Narrow Signal");
        EditText server = input("同步服务 HTTPS 地址", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(origin);
        EditText email = input("邮箱", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        EditText password = input("密码", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        EditText otp = input("动态验证码（已启用时填写）", InputType.TYPE_CLASS_NUMBER);
        button("登录", () -> {
            try { origin = httpsOrigin(value(server).trim()); }
            catch (Exception error) { status.setText("请输入有效的 HTTPS 服务地址。"); return; }
            getPreferences(MODE_PRIVATE).edit().putString("origin", origin).apply();
            JSONObject body = data("email", value(email).trim(), "password", value(password), "code", value(otp), "locale", "zh-CN");
            password.setText("");
            run(() -> call("login", body), this::onAuthentication);
        });
    }
    private void onAuthentication(JSONObject result) {
        if ("email".equals(result.optString("step"))) {
            challenge = result.optString("challenge");
            screen("邮件验证");
            EditText code = input("邮件验证码", InputType.TYPE_CLASS_NUMBER);
            button("确认", () -> run(() -> call("login-email-confirm", data("challenge", challenge, "emailCode", value(code))), this::onAuthentication));
            button("返回", () -> { challenge = ""; showLogin(); });
        } else {
            token = result.optString("token");
            challenge = "";
            if (token.isEmpty()) { status.setText("无效的登录响应。"); return; }
            showThreads(data());
            loadThreads();
        }
    }
    private void loadThreads() {
        run(() -> call("live/list", data("core", core)), this::showThreads);
    }
    private void showThreads(JSONObject response) {
        screen("会话 · " + ("work".equals(core) ? "工作" : "日常"));
        button("日常", () -> { core = "daily"; loadThreads(); });
        button("工作", () -> { core = "work"; loadThreads(); });
        button("刷新", this::loadThreads);
        JSONArray list = response.optJSONArray("threads");
        if (list != null) for (int index = 0; index < list.length(); index++) {
            JSONObject item = list.optJSONObject(index);
            if (item == null) continue;
            String id = item.optString("id"), title = item.optString("title");
            button(title, () -> { thread = id; pendingRequest = ""; showThread(title); });
        }
        EditText title = input("新会话名称", InputType.TYPE_CLASS_TEXT);
        button("新建", () -> {
            String id = UUID.randomUUID().toString(), name = value(title).trim();
            if (name.isEmpty()) return;
            run(() -> call("live/create", data("core", core, "id", id, "title", name)), responseData -> {
                thread = id; pendingRequest = ""; showThread(name);
            });
        });
        button("退出", () -> run(() -> {
            try { call("logout", data()); } catch (Exception ignored) { }
            return data();
        }, unused -> { token = ""; thread = ""; pendingRequest = ""; pendingText = ""; showLogin(); }));
    }
    private JSONArray readThread() throws Exception {
        JSONObject item = call("live/info", data("core", core, "id", thread)).getJSONObject("thread");
        int after = Math.max(0, item.getInt("count") - 64);
        JSONArray all = new JSONArray();
        for (int page = 0; page < 3; page++) {
            JSONObject reply = call("live/exchange", data("core", core, "id", thread, "after", after, "messages", new JSONArray()));
            JSONArray entries = reply.getJSONArray("entries");
            for (int index = 0; index < entries.length(); index++) {
                JSONObject entry = entries.getJSONObject(index);
                after = entry.getInt("seq");
                all.put(entry.getJSONObject("message"));
            }
            if (!reply.getBoolean("more")) break;
        }
        return all;
    }
    private void showThread(String title) {
        run(() -> data("messages", readThread()), response -> conversation(title, response.optJSONArray("messages"), ""));
    }
    private void conversation(String title, JSONArray messages, String notice) {
        screen(title);
        status.setText(notice);
        button("返回会话列表", this::loadThreads);
        button("刷新", () -> showThread(title));
        if (messages != null) for (int index = 0; index < messages.length(); index++) {
            JSONObject item = messages.optJSONObject(index);
            if (item != null) label(("user".equals(item.optString("role")) ? "我" : "Narrow Signal") + "\n" + item.optString("text")).setTextIsSelectable(true);
        }
        EditText composer = input("消息", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        button("发送", () -> {
            String text = value(composer).trim();
            if (text.isEmpty()) return;
            if (text.length() > 12000) { status.setText("消息超过 12,000 字符。"); return; }
            if (pendingRequest.isEmpty() || !pendingText.equals(text)) pendingRequest = UUID.randomUUID().toString();
            pendingText = text;
            run(() -> {
                JSONObject result = call("mobile/send", data("core", core, "id", thread, "request", pendingRequest, "text", text));
                return data("messages", readThread(), "reply", result.optString("reply"));
            }, result -> {
                pendingRequest = ""; pendingText = "";
                String reply = result.optString("reply");
                conversation(title, result.optJSONArray("messages"),
                    "failed".equals(reply) || "busy".equals(reply) ? "已同步，日常模型暂未回复。" : "");
            });
        });
    }

    private static String httpsOrigin(String value) throws Exception {
        URI uri = new URI(value);
        String path = uri.getRawPath();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                || uri.getRawQuery() != null || uri.getRawFragment() != null || (!path.isEmpty() && !"/".equals(path)))
            throw new IOException("Invalid origin");
        return "https://" + uri.getRawAuthority();
    }
    private static JSONObject data(Object... fields) {
        JSONObject out = new JSONObject();
        try { for (int index = 0; index < fields.length; index += 2) out.put((String) fields[index], fields[index + 1]); }
        catch (Exception error) { throw new IllegalArgumentException(error); }
        return out;
    }
    private JSONObject call(String action, JSONObject body) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) URI.create(origin + "/v1/" + action).toURL().openConnection();
        try {
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(35000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("X-Nuvora-Sync", "1");
            if (!token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
            byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(payload.length);
            try (var output = connection.getOutputStream()) { output.write(payload); }
            int code = connection.getResponseCode();
            var source = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (source == null) throw new IOException("请求失败（" + code + "）");
            try (source; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int length;
                while ((length = source.read(buffer)) >= 0) {
                    if (bytes.size() + length > 4_000_000) throw new IOException("响应过大。");
                    bytes.write(buffer, 0, length);
                }
                JSONObject reply = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
                if (code >= 200 && code < 300) return reply;
                String error = reply.optString("code");
                if ("otp_required".equals(error)) throw new IOException("请输入正确的动态验证码。");
                if ("email_code_invalid".equals(error)) throw new IOException("邮件验证码无效或已过期。");
                if ("sync_auth".equals(error)) throw new IOException("请检查邮箱、密码或重新登录。");
                throw new IOException("请求失败（" + code + "）");
            }
        } finally { connection.disconnect(); }
    }

    private interface Operation { JSONObject get() throws Exception; }
    private interface Success { void accept(JSONObject value); }
    private void run(Operation operation, Success success) {
        if (busy) return;
        busy = true; status.setText("同步中…");
        LinearLayout activePage = page;
        setFieldsEnabled(activePage, false);
        network.execute(() -> {
            try {
                JSONObject result = operation.get();
                runOnUiThread(() -> { if (!isDestroyed()) { busy = false; setFieldsEnabled(activePage, true); status.setText(""); success.accept(result); } });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    busy = false;
                    setFieldsEnabled(activePage, true);
                    status.setText(error instanceof IOException && error.getMessage() != null ? error.getMessage() : "无法连接同步服务。");
                });
            }
        });
    }
    private void setFieldsEnabled(LinearLayout elements, boolean enabled) {
        for (int index = 0; index < elements.getChildCount(); index++) {
            View field = elements.getChildAt(index);
            if (field instanceof EditText || field instanceof Button) field.setEnabled(enabled);
        }
    }
}
