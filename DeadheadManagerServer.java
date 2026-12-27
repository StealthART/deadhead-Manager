import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Executors;

/**
 * Zero-dependency single-file Java backend for "deadhead-manager.html".
 *
 * Run:
 *   java DeadheadManagerServer.java
 *   java DeadheadManagerServer.java 9090   (optional custom port)
 *
 * Endpoints:
 *   GET    /                 -> serves "deadhead-manager.html"
 *   GET    /styles.css        -> serves "styles.css"
 *   GET    /app.js            -> serves "app.js"
 *   GET    /writeQueue.mjs    -> serves "writeQueue.mjs"
 *   GET    /api/health       -> {"status":"ok","items":N}
 *   GET    /api/items        -> JSON object { "<id>": <itemJson>, ... }
 *   PUT    /api/items/{id}   -> save/update one item (JSON body)
 *   DELETE /api/items/{id}   -> delete one item
 */
public class DeadheadManagerServer {
    private static final int DEFAULT_PORT = 8080;
    private static final int MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
    private static final Path HTML_FILE = Path.of("deadhead-manager.html");
    private static final Path DATA_FILE = Path.of(System.getProperty("onething.data.file", "onething-data.json"));

    // In-memory store mapping item ID -> raw JSON string value.
    private static final Map<String, String> STORE = new LinkedHashMap<>();

    public static void main(String[] args) throws IOException {
        int port = parsePort(args);
        if (!Files.exists(HTML_FILE)) {
            System.err.println("Error: Could not find " + HTML_FILE.toAbsolutePath());
            System.exit(1);
        }

        loadFromDisk();

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());

        server.createContext("/api/health", DeadheadManagerServer::handleHealth);
        server.createContext("/api/items", DeadheadManagerServer::handleItems);
        server.createContext("/", DeadheadManagerServer::handleStatic);

        server.start();
        System.out.println("Deadhead Manager server running at http://127.0.0.1:" + port + "/");
        System.out.println("Frontend: " + HTML_FILE.toAbsolutePath());
        System.out.println("Data:     " + DATA_FILE.toAbsolutePath() + " (" + STORE.size() + " items loaded)");
        System.out.println("Press Ctrl+C to stop.");
    }

    private static int parsePort(String[] args) {
        if (args.length > 0) {
            return Integer.parseInt(args[0].trim());
        }
        String env = System.getenv("PORT");
        if (env != null && !env.isBlank()) {
            return Integer.parseInt(env.trim());
        }
        return DEFAULT_PORT;
    }

    // ---------- HTTP Handlers ----------

    private static void handleStatic(HttpExchange ex) throws IOException {
        try (ex) {
            if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
                sendJson(ex, 405, "{\"error\":\"Method not allowed\"}");
                return;
            }
            String path = ex.getRequestURI().getPath();
            if ("/".equals(path) || "/index.html".equals(path) || "/deadhead-manager.html".equals(path)) {
                sendStaticFile(ex, HTML_FILE, "text/html; charset=utf-8");
            } else if ("/styles.css".equals(path)) {
                sendStaticFile(ex, Path.of("styles.css"), "text/css");
            } else if ("/app.js".equals(path)) {
                sendStaticFile(ex, Path.of("app.js"), "text/javascript");
            } else if ("/writeQueue.mjs".equals(path)) {
                sendStaticFile(ex, Path.of("writeQueue.mjs"), "text/javascript");
            } else if ("/favicon.ico".equals(path)) {
                ex.sendResponseHeaders(204, -1);
            } else {
                sendJson(ex, 404, "{\"error\":\"Not found\"}");
            }
        }
    }

    private static void sendStaticFile(HttpExchange ex, Path file, String contentType) throws IOException {
        byte[] content = Files.readAllBytes(file);
        ex.getResponseHeaders().set("Content-Type", contentType);
        ex.getResponseHeaders().set("Cache-Control", "no-store");
        ex.sendResponseHeaders(200, content.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(content);
        }
    }

    private static void handleHealth(HttpExchange ex) throws IOException {
        try (ex) {
            if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
                sendJson(ex, 405, "{\"error\":\"Method not allowed\"}");
                return;
            }
            int count;
            synchronized (STORE) {
                count = STORE.size();
            }
            sendJson(ex, 200, "{\"status\":\"ok\",\"items\":" + count + "}");
        }
    }

    static void handleItems(HttpExchange ex) throws IOException {
        try (ex) {
            String method = ex.getRequestMethod().toUpperCase();
            String rawPath = ex.getRequestURI().getRawPath();

            // GET /api/items -> return all items as a JSON object
            if ("/api/items".equals(rawPath) || "/api/items/".equals(rawPath)) {
                if ("GET".equals(method)) {
                    sendJson(ex, 200, serializeStore());
                } else {
                    sendJson(ex, 405, "{\"error\":\"Method not allowed\"}");
                }
                return;
            }

            if (!rawPath.startsWith("/api/items/")) {
                sendJson(ex, 404, "{\"error\":\"Not found\"}");
                return;
            }

            String id;
            try {
                // URLDecoder is for form data and turns '+' into a space; keep '+' literal in paths.
                id = URLDecoder.decode(rawPath.substring("/api/items/".length()).replace("+", "%2B"), StandardCharsets.UTF_8);
            } catch (IllegalArgumentException e) {
                sendJson(ex, 400, "{\"error\":\"Invalid item id\"}");
                return;
            }
            if (!isValidId(id)) {
                sendJson(ex, 400, "{\"error\":\"Invalid item id\"}");
                return;
            }

            switch (method) {
                case "GET" -> {
                    String value;
                    synchronized (STORE) {
                        value = STORE.get(id);
                    }
                    if (value == null) {
                        sendJson(ex, 404, "{\"error\":\"Not found\"}");
                    } else {
                        sendJson(ex, 200, value);
                    }
                }
                case "PUT" -> {
                    String body;
                    try {
                        body = readBody(ex).trim();
                    } catch (BodyTooLargeException e) {
                        sendJson(ex, 413, "{\"error\":\"Request body too large\"}");
                        return;
                    }
                    synchronized (STORE) {
                        String previous = STORE.get(id);
                        if (!storeItemIfJsonObject(id, body)) {
                            sendJson(ex, 400, "{\"error\":\"Request body must be a valid JSON object\"}");
                            return;
                        }
                        try {
                            saveToDisk();
                        } catch (IOException e) {
                            if (previous == null) STORE.remove(id); else STORE.put(id, previous);
                            sendJson(ex, 500, "{\"error\":\"Could not save data\"}");
                            return;
                        }
                    }
                    sendJson(ex, 200, "{\"ok\":true,\"id\":" + jsonString(id) + "}");
                }
                case "DELETE" -> {
                    synchronized (STORE) {
                        String previous = STORE.remove(id);
                        try {
                            saveToDisk();
                        } catch (IOException e) {
                            if (previous != null) STORE.put(id, previous);
                            sendJson(ex, 500, "{\"error\":\"Could not save data\"}");
                            return;
                        }
                    }
                    sendJson(ex, 200, "{\"ok\":true,\"id\":" + jsonString(id) + "}");
                }
                default -> sendJson(ex, 405, "{\"error\":\"Method not allowed\"}");
            }
        }
    }

    // ---------- Helpers ----------

    private static boolean isValidId(String id) {
        if (id == null || id.isEmpty() || id.length() > 128) return false;
        if (id.contains("/") || id.contains("\\") || id.equals(".") || id.equals("..")) return false;
        for (int i = 0; i < id.length(); i++) {
            if (id.charAt(i) < 0x20) return false;
        }
        return true;
    }

    // Validate before changing memory so rejected requests cannot affect the persisted store.
    static boolean storeItemIfJsonObject(String id, String body) {
        if (!isValidId(id) || !JsonObjectValidator.isValid(body)) return false;
        synchronized (STORE) {
            STORE.put(id, body.trim());
        }
        return true;
    }

    private static final class BodyTooLargeException extends IOException {
        BodyTooLargeException() { super("Body too large"); }
    }

    private static String readBody(HttpExchange ex) throws IOException {
        try (InputStream in = ex.getRequestBody()) {
            byte[] bytes = in.readNBytes(MAX_BODY_BYTES + 1);
            if (bytes.length > MAX_BODY_BYTES) {
                throw new BodyTooLargeException();
            }
            return new String(bytes, StandardCharsets.UTF_8);
        }
    }

    private static void sendJson(HttpExchange ex, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.getResponseHeaders().set("Cache-Control", "no-store");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }

    // ---------- Disk Persistence ----------

    private static synchronized void loadFromDisk() throws IOException {
        if (!Files.exists(DATA_FILE)) {
            return;
        }
        String raw = Files.readString(DATA_FILE, StandardCharsets.UTF_8).trim();
        if (raw.isEmpty()) {
            return;
        }
        Map<String, String> parsed = parseTopLevelObject(raw);
        synchronized (STORE) {
            STORE.clear();
            STORE.putAll(parsed);
        }
    }

    private static synchronized void saveToDisk() throws IOException {
        String json = serializeStore();
        Path tmp = DATA_FILE.resolveSibling(DATA_FILE.getFileName() + ".tmp");
        Files.writeString(tmp, json, StandardCharsets.UTF_8);
        try {
            Files.move(tmp, DATA_FILE, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException e) {
            Files.move(tmp, DATA_FILE, StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private static String serializeStore() {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n");
        synchronized (STORE) {
            int i = 0;
            int total = STORE.size();
            for (Map.Entry<String, String> entry : STORE.entrySet()) {
                sb.append("  ").append(jsonString(entry.getKey())).append(": ").append(entry.getValue());
                if (++i < total) sb.append(",");
                sb.append("\n");
            }
        }
        sb.append("}\n");
        return sb.toString();
    }

    private static String jsonString(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        sb.append("\"");
        return sb.toString();
    }

    // Minimal top-level JSON object parser: extracts "key": <raw-json-value> entries.
    private static Map<String, String> parseTopLevelObject(String json) throws IOException {
        Map<String, String> result = new LinkedHashMap<>();
        int i = skipWs(json, 0);
        if (i >= json.length() || json.charAt(i) != '{') {
            throw new IOException("Invalid data file: expected '{'");
        }
        i = skipWs(json, i + 1);
        if (i < json.length() && json.charAt(i) == '}') {
            return result;
        }
        while (i < json.length()) {
            int[] keyEnd = new int[1];
            String key = readJsonString(json, i, keyEnd);
            i = skipWs(json, keyEnd[0]);
            if (i >= json.length() || json.charAt(i) != ':') {
                throw new IOException("Invalid data file: expected ':'");
            }
            i = skipWs(json, i + 1);
            int valEnd = findValueEnd(json, i);
            String rawValue = json.substring(i, valEnd).trim();
            result.put(key, rawValue);
            i = skipWs(json, valEnd);
            if (i < json.length() && json.charAt(i) == ',') {
                i = skipWs(json, i + 1);
                continue;
            }
            if (i < json.length() && json.charAt(i) == '}') {
                break;
            }
            throw new IOException("Invalid data file: expected ',' or '}'");
        }
        return result;
    }

    private static int skipWs(String s, int i) {
        while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++;
        return i;
    }

    private static String readJsonString(String s, int start, int[] outEnd) throws IOException {
        if (start >= s.length() || s.charAt(start) != '"') {
            throw new IOException("Invalid data file: expected '\"'");
        }
        StringBuilder sb = new StringBuilder();
        int i = start + 1;
        while (i < s.length()) {
            char c = s.charAt(i++);
            if (c == '\\') {
                if (i >= s.length()) throw new IOException("Unterminated escape sequence");
                char e = s.charAt(i++);
                switch (e) {
                    case '"' -> sb.append('"');
                    case '\\' -> sb.append('\\');
                    case '/' -> sb.append('/');
                    case 'b' -> sb.append('\b');
                    case 'f' -> sb.append('\f');
                    case 'n' -> sb.append('\n');
                    case 'r' -> sb.append('\r');
                    case 't' -> sb.append('\t');
                    case 'u' -> {
                        if (i + 4 > s.length()) throw new IOException("Invalid unicode escape");
                        sb.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                        i += 4;
                    }
                    default -> throw new IOException("Unknown escape: \\" + e);
                }
            } else if (c == '"') {
                outEnd[0] = i;
                return sb.toString();
            } else {
                sb.append(c);
            }
        }
        throw new IOException("Unterminated JSON string");
    }

    private static int findValueEnd(String s, int start) throws IOException {
        if (start >= s.length()) throw new IOException("Unexpected end of JSON");
        char first = s.charAt(start);
        if (first == '{' || first == '[') {
            int depth = 0;
            boolean inStr = false;
            for (int i = start; i < s.length(); i++) {
                char c = s.charAt(i);
                if (inStr) {
                    if (c == '\\') i++;
                    else if (c == '"') inStr = false;
                } else {
                    if (c == '"') inStr = true;
                    else if (c == '{' || c == '[') depth++;
                    else if (c == '}' || c == ']') {
                        depth--;
                        if (depth == 0) return i + 1;
                    }
                }
            }
            throw new IOException("Unterminated JSON object/array");
        }
        if (first == '"') {
            int[] end = new int[1];
            readJsonString(s, start, end);
            return end[0];
        }
        int i = start;
        while (i < s.length() && s.charAt(i) != ',' && s.charAt(i) != '}' && !Character.isWhitespace(s.charAt(i))) {
            i++;
        }
        return i;
    }

    /** Strict JSON parser used to validate complete object request bodies without dependencies. */
    static final class JsonObjectValidator {
        private final String input;
        private int pos;

        private JsonObjectValidator(String input) { this.input = input; }

        static boolean isValid(String input) {
            if (input == null) return false;
            try {
                JsonObjectValidator parser = new JsonObjectValidator(input);
                parser.ws();
                if (parser.peek() != '{') return false;
                parser.object();
                parser.ws();
                return parser.pos == input.length();
            } catch (IllegalArgumentException ex) {
                return false;
            }
        }

        private char peek() { return pos < input.length() ? input.charAt(pos) : '\0'; }
        private char take() {
            if (pos >= input.length()) throw bad();
            return input.charAt(pos++);
        }
        private void expect(char c) { if (take() != c) throw bad(); }
        private IllegalArgumentException bad() { return new IllegalArgumentException("Invalid JSON at " + pos); }
        private void ws() {
            while (pos < input.length()) {
                char c = input.charAt(pos);
                if (c == ' ' || c == '\t' || c == '\r' || c == '\n') pos++;
                else break;
            }
        }
        private void object() {
            expect('{'); ws();
            if (peek() == '}') { pos++; return; }
            while (true) {
                string(); ws(); expect(':'); ws(); value(); ws();
                if (peek() == '}') { pos++; return; }
                expect(','); ws();
            }
        }
        private void array() {
            expect('['); ws();
            if (peek() == ']') { pos++; return; }
            while (true) {
                value(); ws();
                if (peek() == ']') { pos++; return; }
                expect(','); ws();
            }
        }
        private void value() {
            switch (peek()) {
                case '{' -> object();
                case '[' -> array();
                case '"' -> string();
                case 't' -> literal("true");
                case 'f' -> literal("false");
                case 'n' -> literal("null");
                default -> number();
            }
        }
        private void string() {
            expect('"');
            while (true) {
                char c = take();
                if (c == '"') return;
                if (c < 0x20) throw bad();
                if (c != '\\') continue;
                char escape = take();
                if (escape == '"' || escape == '\\' || escape == '/' || escape == 'b' || escape == 'f'
                        || escape == 'n' || escape == 'r' || escape == 't') continue;
                if (escape != 'u') throw bad();
                for (int i = 0; i < 4; i++) if (!isAsciiHex(take())) throw bad();
            }
        }
        private boolean isAsciiHex(char c) {
            return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
        }
        private void literal(String text) {
            for (int i = 0; i < text.length(); i++) if (take() != text.charAt(i)) throw bad();
        }
        private void number() {
            if (peek() == '-') pos++;
            if (peek() == '0') pos++;
            else {
                if (peek() < '1' || peek() > '9') throw bad();
                while (peek() >= '0' && peek() <= '9') pos++;
            }
            if (peek() == '.') {
                pos++;
                if (peek() < '0' || peek() > '9') throw bad();
                while (peek() >= '0' && peek() <= '9') pos++;
            }
            if (peek() == 'e' || peek() == 'E') {
                pos++;
                if (peek() == '+' || peek() == '-') pos++;
                if (peek() < '0' || peek() > '9') throw bad();
                while (peek() >= '0' && peek() <= '9') pos++;
            }
        }
    }
}
