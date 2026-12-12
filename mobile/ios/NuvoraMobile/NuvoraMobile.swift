import Foundation
import SwiftUI

@main
struct NuvoraMobileApp: App {
    var body: some Scene { WindowGroup { WorkspaceView() } }
}

private struct PhoneError: LocalizedError {
    let text: String
    var errorDescription: String? { text }
}
private final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
private struct Thread: Decodable, Identifiable { let id: String; let title: String; let count: Int }
private struct ThreadList: Decodable { let threads: [Thread] }
private struct ThreadInfo: Decodable { let thread: Thread }
private struct Entry: Decodable, Identifiable {
    struct Message: Decodable { let role: String; let text: String }
    let seq: Int
    let message: Message
    var id: Int { seq }
}
private struct Batch: Decodable { let entries: [Entry]; let more: Bool }
private struct SignIn: Decodable { let token: String?; let challenge: String? }
private struct Created: Decodable { let id: String }
private struct Sent: Decodable { let reply: String }
private struct Done: Decodable { let ok: Bool }

@MainActor
private final class Workspace: ObservableObject {
    @Published var server = UserDefaults.standard.string(forKey: "server") ?? ""
    @Published var signedIn = false
    @Published var challenge = ""
    @Published var core = "daily"
    @Published var threads: [Thread] = []
    @Published var thread: Thread?
    @Published var entries: [Entry] = []
    @Published var status = ""
    @Published var busy = false
    private var token = ""
    private var pending: (text: String, request: String)?
    private let session = URLSession(configuration: .ephemeral)

    func run(_ operation: @MainActor @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        status = ""
        Task {
            defer { busy = false }
            do { try await operation() }
            catch { status = error.localizedDescription }
        }
    }
    private func origin() throws -> URL {
        let raw = server.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URLComponents(string: raw), url.scheme?.lowercased() == "https",
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.path.isEmpty || url.path == "/", let result = url.url else {
            throw PhoneError(text: "请输入有效的 HTTPS 同步服务地址。")
        }
        return result
    }
    private func fetch<T: Decodable>(_ action: String, _ body: [String: Any] = [:], as type: T.Type) async throws -> T {
        let base = try origin()
        let endpoint = action.split(separator: "/").reduce(base.appendingPathComponent("v1")) { $0.appendingPathComponent(String($1)) }
        var request = URLRequest(url: endpoint,
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 35)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "X-Nuvora-Sync")
        if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request, delegate: NoRedirect())
        guard data.count <= 4_000_000, let http = response as? HTTPURLResponse else {
            throw PhoneError(text: "无法读取同步服务响应。")
        }
        guard (200..<300).contains(http.statusCode) else {
            let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            let code = result?["code"] as? String
            let labels = ["otp_required": "请输入正确的动态验证码。", "sync_auth": "请检查邮箱、密码或重新登录。",
                          "email_code_invalid": "邮件验证码无效或已过期。", "live_missing": "此会话已被移除。"]
            throw PhoneError(text: labels[code ?? ""] ?? "请求失败（\(http.statusCode)）")
        }
        return try JSONDecoder().decode(type, from: data)
    }
    private func accept(_ reply: SignIn) async throws {
        if let token = reply.token, !token.isEmpty {
            self.token = token
            challenge = ""
            signedIn = true
            try await reload()
        } else if let challenge = reply.challenge {
            self.challenge = challenge
        } else {
            throw PhoneError(text: "无效的登录响应。")
        }
    }
    func signIn(email: String, password: String, code: String) async throws {
        server = try origin().absoluteString
        UserDefaults.standard.set(server, forKey: "server")
        let reply = try await fetch("login", ["email": email, "password": password, "code": code, "locale": "zh-CN"], as: SignIn.self)
        try await accept(reply)
    }
    func confirm(_ code: String) async throws {
        let reply = try await fetch("login-email-confirm", ["challenge": challenge, "emailCode": code], as: SignIn.self)
        try await accept(reply)
    }
    func signOut() async {
        _ = try? await fetch("logout", as: Done.self)
        token = ""; challenge = ""; signedIn = false; thread = nil; pending = nil; entries = []; threads = []
    }
    func reload() async throws {
        threads = try await fetch("live/list", ["core": core], as: ThreadList.self).threads
    }
    func open(_ item: Thread) async throws {
        pending = nil
        thread = item
        entries = []
        try await loadMessages()
    }
    func closeThread() { thread = nil; pending = nil; entries = [] }
    func create(_ title: String) async throws {
        let id = UUID().uuidString.lowercased()
        let result = try await fetch("live/create", ["core": core, "id": id, "title": title], as: Created.self)
        try await reload()
        try await open(Thread(id: result.id, title: title, count: 0))
    }
    func loadMessages() async throws {
        guard let thread else { return }
        let info = try await fetch("live/info", ["core": core, "id": thread.id], as: ThreadInfo.self)
        var after = max(0, info.thread.count - 64)
        var result: [Entry] = []
        for _ in 0..<3 {
            let page = try await fetch("live/exchange", ["core": core, "id": thread.id, "after": after, "messages": []], as: Batch.self)
            result.append(contentsOf: page.entries)
            guard page.more, let last = page.entries.last else { break }
            after = last.seq
        }
        entries = result
    }
    func send(_ text: String) async throws {
        guard let thread else { return }
        let id = pending.flatMap { $0.text == text ? $0.request : nil } ?? UUID().uuidString.lowercased()
        pending = (text, id)
        let sent = try await fetch("mobile/send", ["core": core, "id": thread.id, "request": id, "text": text], as: Sent.self)
        try await loadMessages()
        pending = nil
        if ["failed", "busy"].contains(sent.reply) { status = "已同步，日常模型暂未回复。" }
    }
}

private struct WorkspaceView: View {
    @StateObject private var workspace = Workspace()
    @State private var email = "", password = "", code = "", emailCode = "", name = "", draft = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 4) {
                if workspace.busy { ProgressView().accessibilityLabel("同步中") }
                if !workspace.status.isEmpty { Text(workspace.status).font(.footnote).padding(8).accessibilityAddTraits(.updatesFrequently) }
                Group {
                    if !workspace.signedIn {
                        signInForm
                    } else if let thread = workspace.thread {
                        threadView(thread)
                    } else {
                        threadList
                    }
                }.disabled(workspace.busy)
            }
            .navigationTitle(workspace.thread?.title ?? "Narrow Signal")
        }
    }

    private var signInForm: some View {
        Form {
            if workspace.challenge.isEmpty {
                TextField("同步服务 HTTPS 地址", text: $workspace.server).keyboardType(.URL).textInputAutocapitalization(.never)
                TextField("邮箱", text: $email).keyboardType(.emailAddress).textContentType(.username).textInputAutocapitalization(.never)
                SecureField("密码", text: $password).textContentType(.password)
                TextField("动态验证码（已启用时填写）", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
                Button("登录") {
                    let secret = password
                    password = ""
                    workspace.run { try await workspace.signIn(email: email.trimmingCharacters(in: .whitespaces), password: secret, code: code) }
                }
            } else {
                TextField("邮件验证码", text: $emailCode).keyboardType(.numberPad).textContentType(.oneTimeCode)
                Button("确认") { workspace.run { try await workspace.confirm(emailCode); emailCode = "" } }
                Button("返回") { workspace.challenge = ""; emailCode = "" }
            }
        }
    }
    private var threadList: some View {
        List {
            Picker("核心", selection: $workspace.core) { Text("日常").tag("daily"); Text("工作").tag("work") }
                .pickerStyle(.segmented)
                .onChange(of: workspace.core) { _, _ in
                    workspace.threads = []
                    workspace.run { try await workspace.reload() }
                }
            Section("已同步会话") {
                if workspace.threads.isEmpty { Text("暂无会话").foregroundStyle(.secondary) }
                ForEach(workspace.threads) { item in
                    Button(item.title) { draft = ""; workspace.run { try await workspace.open(item) } }
                }
                Button("刷新") { workspace.run { try await workspace.reload() } }
            }
            Section("新建会话") {
                TextField("会话名称", text: $name)
                Button("新建") { workspace.run { try await workspace.create(name); name = ""; draft = "" } }
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || name.utf16.count > 120)
            }
            Button("退出") { workspace.run { await workspace.signOut(); draft = ""; code = "" } }
        }
    }
    private func threadView(_ thread: Thread) -> some View {
        VStack(alignment: .leading) {
            HStack {
                Button("会话列表") { workspace.closeThread(); draft = "" }
                Spacer()
                Button("刷新") { workspace.run { try await workspace.loadMessages() } }
            }.padding(.horizontal)
            List(workspace.entries) { entry in
                VStack(alignment: .leading, spacing: 5) {
                    Text(entry.message.role == "user" ? "我" : "Narrow Signal").font(.caption).foregroundStyle(.secondary)
                    Text(entry.message.text).textSelection(.enabled)
                }
            }
            TextField("消息", text: $draft, axis: .vertical).lineLimit(2...5).textFieldStyle(.roundedBorder).padding(.horizontal)
            Button("发送") {
                let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                workspace.run { try await workspace.send(text); draft = "" }
            }.buttonStyle(.borderedProminent).padding(.horizontal)
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.utf16.count > 12000)
        }
    }
}
