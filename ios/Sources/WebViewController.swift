import UIKit
import WebKit

final class WebViewController: UIViewController, WKUIDelegate, WKNavigationDelegate {
    private let apiBase = "https://giasugioi.pages.dev"
    private let webFiles = ["index.html", "style.css", "logic.js", "app.js"]

    private var webView: WKWebView!
    private var isCheckingUpdate = false
    private var promptedVersion: String?

    private var webDir: URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return appSupport.appendingPathComponent("GiaSuGioiWeb", isDirectory: true)
    }

    private var versionFileURL: URL {
        webDir.appendingPathComponent("version.txt")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.965, green: 0.969, blue: 0.984, alpha: 1.0)

        seedBundledWebIfNeeded()
        setupWebView()
        loadLocalApp()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
        checkForOTAUpdate()
    }

    @objc private func handleWillEnterForeground() {
        checkForOTAUpdate()
    }

    // MARK: - Local Offline Web Seed

    private func seedBundledWebIfNeeded() {
        let fm = FileManager.default
        try? fm.createDirectory(at: webDir, withIntermediateDirectories: true)

        guard let bundleWww = Bundle.main.url(forResource: "www", withExtension: nil) else { return }
        let bundleVersion = (try? String(contentsOf: bundleWww.appendingPathComponent("version.txt"), encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? "1.1.0"
        let currentVersion = currentInstalledVersion()

        let indexExists = fm.fileExists(atPath: webDir.appendingPathComponent("index.html").path)
        let shouldSeed = !indexExists || compareVersions(bundleVersion, isNewerThan: currentVersion)
        guard shouldSeed else { return }

        for name in webFiles {
            let src = bundleWww.appendingPathComponent(name)
            let dst = webDir.appendingPathComponent(name)
            if fm.fileExists(atPath: src.path) {
                try? fm.removeItem(at: dst)
                try? fm.copyItem(at: src, to: dst)
            }
        }
        try? bundleVersion.write(to: versionFileURL, atomically: true, encoding: .utf8)
    }

    private func currentInstalledVersion() -> String {
        (try? String(contentsOf: versionFileURL, encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? "0.0.0"
    }

    private func compareVersions(_ lhs: String, isNewerThan rhs: String) -> Bool {
        let a = lhs.split(separator: ".").map { Int($0) ?? 0 }
        let b = rhs.split(separator: ".").map { Int($0) ?? 0 }
        let count = max(a.count, b.count)
        for i in 0..<count {
            let va = i < a.count ? a[i] : 0
            let vb = i < b.count ? b[i] : 0
            if va != vb { return va > vb }
        }
        return false
    }

    // MARK: - WKWebView Setup

    private func setupWebView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")

        // Tell app.js to sync with Cloudflare Pages API while running offline from local files.
        let injectJS = "window.GIASUGIOI_API_BASE = '\(apiBase)';"
        let userScript = WKUserScript(source: injectJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        config.userContentController.addUserScript(userScript)

        webView = WKWebView(frame: .zero, configuration: config)
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.scrollView.bounces = true
        webView.isOpaque = false
        webView.backgroundColor = .clear

        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    private func loadLocalApp() {
        let indexURL = webDir.appendingPathComponent("index.html")
        webView.loadFileURL(indexURL, allowingReadAccessTo: webDir)
    }

    // MARK: - In-App OTA Update

    private struct VersionResponse: Decodable {
        let ok: Bool
        let version: String
        let notes: String?
        let assets: [String]?
    }

    private func checkForOTAUpdate() {
        guard !isCheckingUpdate, let url = URL(string: "\(apiBase)/api/app-version") else { return }
        isCheckingUpdate = true

        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        req.httpMethod = "GET"

        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard let self = self else { return }
            defer { self.isCheckingUpdate = false }

            guard error == nil,
                  let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let data = data,
                  let info = try? JSONDecoder().decode(VersionResponse.self, from: data),
                  info.ok else { return }

            let current = self.currentInstalledVersion()
            guard self.compareVersions(info.version, isNewerThan: current),
                  self.promptedVersion != info.version else { return }

            self.promptedVersion = info.version
            DispatchQueue.main.async {
                self.promptUpdate(to: info)
            }
        }.resume()
    }

    private func promptUpdate(to info: VersionResponse) {
        let message = (info.notes?.isEmpty == false)
            ? "\(info.notes!)\n\nDữ liệu học sinh và lịch dạy vẫn được giữ nguyên."
            : "Đã có bản cải tiến mới cho GiaSuGioi. Dữ liệu của bạn vẫn được giữ nguyên."

        let alert = UIAlertController(
            title: "Có phiên bản mới (v\(info.version))",
            message: message,
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "Để sau", style: .cancel))
        alert.addAction(UIAlertAction(title: "Cập nhật ngay", style: .default) { [weak self] _ in
            self?.downloadAndApplyUpdate(info)
        })
        present(alert, animated: true)
    }

    private func downloadAndApplyUpdate(_ info: VersionResponse) {
        let allowed = Set(webFiles)
        let rawList = (info.assets?.isEmpty == false) ? info.assets! : webFiles
        let assetNames = rawList.map { $0.hasPrefix("/") ? String($0.dropFirst()) : $0 }.filter { allowed.contains($0) }
        guard !assetNames.isEmpty else { return }

        let fm = FileManager.default
        let stagingDir = webDir.deletingLastPathComponent().appendingPathComponent("GiaSuGioiStaging", isDirectory: true)
        try? fm.removeItem(at: stagingDir)
        try? fm.createDirectory(at: stagingDir, withIntermediateDirectories: true)

        let group = DispatchGroup()
        var failed = false
        let lock = NSLock()

        for cleanName in assetNames {
            guard let url = URL(string: "\(apiBase)/\(cleanName)") else { failed = true; continue }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
            req.httpMethod = "GET"

            group.enter()
            URLSession.shared.dataTask(with: req) { data, response, error in
                defer { group.leave() }
                guard error == nil,
                      let http = response as? HTTPURLResponse, http.statusCode == 200,
                      let data = data, !data.isEmpty else {
                    lock.lock(); failed = true; lock.unlock()
                    return
                }
                let dst = stagingDir.appendingPathComponent(cleanName)
                do {
                    try data.write(to: dst, options: .atomic)
                } catch {
                    lock.lock(); failed = true; lock.unlock()
                }
            }.resume()
        }

        group.notify(queue: .main) { [weak self] in
            guard let self = self else { return }
            defer { try? fm.removeItem(at: stagingDir) }

            if failed {
                let errAlert = UIAlertController(
                    title: "Cập nhật chưa thành công",
                    message: "Kiểm tra kết nối mạng rồi thử lại. Phiên bản hiện tại vẫn hoạt động bình thường.",
                    preferredStyle: .alert
                )
                errAlert.addAction(UIAlertAction(title: "Đóng", style: .default))
                self.present(errAlert, animated: true)
                return
            }

            // Atomically replace files only after every asset downloaded cleanly.
            for cleanName in assetNames {
                let src = stagingDir.appendingPathComponent(cleanName)
                let dst = self.webDir.appendingPathComponent(cleanName)
                if fm.fileExists(atPath: src.path) {
                    try? fm.removeItem(at: dst)
                    try? fm.copyItem(at: src, to: dst)
                }
            }
            try? info.version.write(to: self.versionFileURL, atomically: true, encoding: .utf8)
            self.loadLocalApp()

            let okAlert = UIAlertController(
                title: "Đã cập nhật thành công",
                message: "GiaSuGioi đã nâng cấp lên phiên bản v\(info.version).",
                preferredStyle: .alert
            )
            okAlert.addAction(UIAlertAction(title: "OK", style: .default))
            self.present(okAlert, animated: true)
        }
    }

    // MARK: - Native JS Dialogs (alert / confirm / prompt)

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: "GiaSuGioi", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: "Xác nhận", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Hủy", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = UIAlertController(title: "GiaSuGioi", message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Hủy", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        present(alert, animated: true)
    }
}
