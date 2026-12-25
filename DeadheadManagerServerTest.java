/** Focused dependency-free regression checks. Run with: javac DeadheadManagerServer.java DeadheadManagerServerTest.java && java DeadheadManagerServerTest */
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpContext;
import com.sun.net.httpserver.HttpPrincipal;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;

public final class DeadheadManagerServerTest {
    private static int checks;

    public static void main(String[] args) throws Exception {
        Path dataFile = Files.createTempDirectory("deadhead-manager-server-test").resolve("items.json");
        System.setProperty("onething.data.file", dataFile.toString());
        validObjects();
        malformedObjects();
        rejectedPutDoesNotChangeStoreOrDisk(dataFile);
        System.out.println("DeadheadManagerServerTest: " + checks + " checks passed");
    }

    private static void validObjects() {
        String[] values = {
            "{}",
            " { \"task\": \"focus\", \"nested\": {\"items\":[1,-2.5e+3,true,false,null,{}]} } ",
            "{\"escapes\":\"quote: \\\" slash: \\/ slash2: \\\\ newline: \\n tab: \\t unicode: \\u263A\"}",
            "{\"array\":[[],[\"x\",{\"y\":0}]],\"negative\":-0,\"fraction\":0.12,\"exp\":1E-2}"
        };
        for (String value : values) check(DeadheadManagerServer.JsonObjectValidator.isValid(value), "expected valid: " + value);
    }

    private static void malformedObjects() {
        String[] values = {
            "", "[]", "null", "{broken}", "{\"a\":}", "{\"a\":1,}", "{\"a\" 1}",
            "{\"a\":01}", "{\"a\":.5}", "{\"a\":1.}", "{\"a\":1e}",
            "{\"a\":\\\"bad\\\"}", "{\"a\":\"bad\\q\"}", "{\"a\":\"bad\\u12G4\"}",
            "{\"a\":\"raw\nnewline\"}", "{\"a\":[1,2}", "{\"a\":{]}", "{} trailing"
        };
        for (String value : values) check(!DeadheadManagerServer.JsonObjectValidator.isValid(value), "expected invalid: " + value);
    }

    private static void rejectedPutDoesNotChangeStoreOrDisk(Path dataFile) throws Exception {
        String id = "integrity-test-item";
        String original = "{\"k\":\"task\",\"title\":\"confirmed\"}";
        FakeExchange valid = request("PUT", "/api/items/" + id, original);
        DeadheadManagerServer.handleItems(valid);
        check(valid.status == 200, "valid object PUT should succeed");
        byte[] persistedSnapshot = Files.readAllBytes(dataFile);

        FakeExchange invalid = request("PUT", "/api/items/" + id, "{broken}");
        DeadheadManagerServer.handleItems(invalid);
        check(invalid.status == 400, "malformed object PUT should return HTTP 400");
        check(java.util.Arrays.equals(persistedSnapshot, Files.readAllBytes(dataFile)), "rejected PUT must leave the disk file unchanged");

        FakeExchange read = request("GET", "/api/items/" + id, "");
        DeadheadManagerServer.handleItems(read);
        check(read.status == 200 && original.equals(read.response.toString()), "rejected PUT must preserve the existing item");
        Files.deleteIfExists(dataFile);
        Files.deleteIfExists(dataFile.getParent());
    }

    private static FakeExchange request(String method, String path, String body) {
        return new FakeExchange(method, path, body);
    }

    private static final class FakeExchange extends HttpExchange {
        private final String method;
        private final URI uri;
        private final ByteArrayInputStream request;
        private final ByteArrayOutputStream response = new ByteArrayOutputStream();
        private final Headers requestHeaders = new Headers();
        private final Headers responseHeaders = new Headers();
        private int status;

        FakeExchange(String method, String path, String body) {
            this.method = method;
            this.uri = URI.create("http://localhost" + path);
            this.request = new ByteArrayInputStream(body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        @Override public Headers getRequestHeaders() { return requestHeaders; }
        @Override public Headers getResponseHeaders() { return responseHeaders; }
        @Override public URI getRequestURI() { return uri; }
        @Override public String getRequestMethod() { return method; }
        @Override public int getResponseCode() { return status; }
        @Override public HttpContext getHttpContext() { return null; }
        @Override public void close() {}
        @Override public InputStream getRequestBody() { return request; }
        @Override public OutputStream getResponseBody() { return response; }
        @Override public void sendResponseHeaders(int responseCode, long responseLength) { status = responseCode; }
        @Override public InetSocketAddress getRemoteAddress() { return new InetSocketAddress("127.0.0.1", 1); }
        @Override public InetSocketAddress getLocalAddress() { return new InetSocketAddress("127.0.0.1", 2); }
        @Override public String getProtocol() { return "HTTP/1.1"; }
        @Override public Object getAttribute(String name) { return null; }
        @Override public void setAttribute(String name, Object value) {}
        @Override public void setStreams(InputStream input, OutputStream output) {}
        @Override public HttpPrincipal getPrincipal() { return null; }
    }

    private static void check(boolean ok, String message) {
        checks++;
        if (!ok) throw new AssertionError(message);
    }
}
