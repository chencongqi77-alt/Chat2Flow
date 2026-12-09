package org.javacam.workbench;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Arrays;
import java.util.Locale;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.HtmlUtils;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

@Component
class PersonalWorkbenchSources {
    private static final Pattern REPOSITORY = Pattern.compile("[A-Za-z0-9_.-]{1,100}");
    private static final Pattern ARXIV = Pattern.compile(
            "^/(?:abs|pdf|html)/((?:[0-9]{4}\\.[0-9]{4,5}|[a-zA-Z-]+(?:\\.[a-zA-Z-]+)?/[0-9]{7}))(?:v[0-9]+)?(?:\\.pdf)?/?$");
    private static final Pattern ABSTRACT = Pattern.compile(
            "<blockquote\\s+class=\"abstract(?:\\s+[^\"]*)?\"[^>]*>(.*?)</blockquote>", Pattern.DOTALL);
    private static final Pattern AUTHOR = Pattern.compile("<meta\\s+name=\"citation_author\"\\s+content=\"([^\"]*)\"");
    private static final Pattern YEAR = Pattern.compile("<meta\\s+name=\"citation_date\"\\s+content=\"([0-9]{4})/");
    private static final int LIMIT = PersonalWorkbenchService.MAX_SOURCE_BYTES;

    record GithubSource(String url, String title, String filename, String content) {}
    record Preview(String summary, String authors, String venue, int year) {}
    private record GithubPath(String repository, String ref, String path) {
        String sourceUrl() {
            return "https://github.com/" + repository +
                    (path.isEmpty() ? "" : "/blob/" + encode(ref) + "/" + encodePath(path));
        }
    }
    private record Reply(int status, String body) {}

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
    private final String token;
    private final ObjectMapper json;

    PersonalWorkbenchSources(@Value("${GITHUB_TOKEN:}") String token, ObjectMapper json) {
        this.token = token.strip();
        this.json = json;
    }

    GithubSource github(String url) {
        GithubPath source = githubPath(url);
        String base = "https://api.github.com/repos/" + source.repository();
        String address = source.path().isEmpty() ? base + "/readme"
                : base + "/contents/" + encodePath(source.path()) + "?ref=" + encode(source.ref());
        Reply result;
        try {
            result = get(address, "application/vnd.github.raw+json", "");
            if (result.status() == 403 || result.status() == 429) result = publicFallback(base, source, result);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "无法读取 GitHub 清单，可以上传文件或粘贴内容");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "GitHub 导入已中断，请重试");
        }
        if (result.status() == 404)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "未找到公开仓库或清单文件");
        if (result.status() == 403 || result.status() == 429)
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "GitHub 暂时限制请求，可以上传文件或粘贴内容");
        if (result.status() != 200)
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "GitHub 未返回清单，可以上传文件或粘贴内容");
        return new GithubSource(source.sourceUrl(), source.repository().substring(source.repository().indexOf('/') + 1),
                source.path().isEmpty() ? "README.md" : source.path(), result.body());
    }

    private Reply publicFallback(String base, GithubPath source, Reply failure) throws IOException, InterruptedException {
        String ref = source.ref();
        if (ref.isEmpty() && !token.isEmpty()) {
            // A shared token may discover a public repository's default branch. Contents are fetched anonymously.
            Reply metadata = get(base, "application/vnd.github+json", token);
            if (metadata.status() == 200) {
                try {
                    var repository = json.readTree(metadata.body());
                    if ("public".equals(repository.path("visibility").asString("")) && !repository.path("private").asBoolean(true))
                        ref = repository.path("default_branch").asString("");
                } catch (JacksonException ignored) {
                    return failure;
                }
            }
        }
        String filename = source.path().isEmpty() ? "README.md" : source.path();
        for (String branch : ref.isEmpty() ? new String[]{"HEAD", "main", "master"} : new String[]{ref}) {
            Reply response = get("https://raw.githubusercontent.com/" + source.repository() + "/" + encode(branch)
                    + "/" + encodePath(filename), "text/plain", "");
            if (response.status() == 200) return response;
        }
        return failure;
    }

    Preview preview(PersonalWorkbenchMap.Paper paper) {
        Preview original = new Preview(paper.summary(), paper.authors(), paper.venue(), paper.year());
        String arxiv = arxivId(paper.url());
        if (arxiv.isEmpty() || !original.summary().isEmpty() && !original.authors().isEmpty() && original.year() != 0)
            return original;
        try {
            Reply reply = get("https://arxiv.org/abs/" + encodePath(arxiv), "text/html", "");
            if (reply.status() != 200) return original;
            var match = ABSTRACT.matcher(reply.body());
            String summary = match.find() ? HtmlUtils.htmlUnescape(match.group(1).replaceAll("<[^>]*>", " "))
                    .replaceFirst("^\\s*Abstract\\s*:\\s*", "") : "";
            String authors = AUTHOR.matcher(reply.body()).results().limit(30)
                    .map(author -> HtmlUtils.htmlUnescape(author.group(1))).collect(Collectors.joining("；"));
            var date = YEAR.matcher(reply.body());
            int year = original.year() != 0 ? original.year() : date.find() ? Integer.parseInt(date.group(1)) : 0;
            return new Preview(original.summary().isEmpty() ? PersonalWorkbenchMap.shortText(summary, 5000) : original.summary(),
                    original.authors().isEmpty() ? PersonalWorkbenchMap.shortText(authors, 1200) : original.authors(),
                    original.venue().isEmpty() ? "arXiv" : original.venue(), year);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return original;
        } catch (IOException | ResponseStatusException e) {
            return original;
        }
    }

    static String arxivId(String value) {
        URI uri = httpUri(value);
        if (uri == null || !uri.getHost().toLowerCase(Locale.ROOT).matches("(?:www\\.)?arxiv\\.org")) return "";
        var match = ARXIV.matcher(uri.getPath());
        return match.matches() ? match.group(1) : "";
    }

    static URI httpUri(String value) {
        if (value.length() > 2048) return null;
        try {
            URI uri = URI.create(value);
            if (uri.getHost() == null || uri.getUserInfo() != null || uri.getPort() != -1
                    || !("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) return null;
            return uri;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static GithubPath githubPath(String value) {
        URI uri = httpUri(value);
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || !"github.com".equalsIgnoreCase(uri.getHost()))
            throw invalidGithub();
        // Split before decoding so an encoded slash in a branch name still identifies one ref.
        String[] parts = uri.getRawPath().split("/");
        if (parts.length < 3 || !validRepositoryPart(parts[1]) || !validRepositoryPart(parts[2])) throw invalidGithub();
        String repo = parts[1] + "/" + parts[2].replaceFirst("\\.git$", "");
        if (parts.length == 3) return new GithubPath(repo, "", "");
        if (parts.length < 6 || !"blob".equals(parts[3])) throw invalidGithub();
        String ref = URI.create("/" + parts[4]).getPath().substring(1);
        String file = URI.create("/" + String.join("/", Arrays.copyOfRange(parts, 5, parts.length))).getPath().substring(1);
        if (!ref.matches("[A-Za-z0-9_./-]{1,200}") || ref.contains("..") || file.length() > 700
                || !file.toLowerCase(Locale.ROOT).matches(".*\\.(md|markdown|txt|csv)")
                || Arrays.stream(file.split("/", -1)).anyMatch(part -> part.isBlank() || part.equals(".") || part.equals("..")))
            throw invalidGithub();
        return new GithubPath(repo, ref, file);
    }

    private static boolean validRepositoryPart(String part) {
        return REPOSITORY.matcher(part).matches() && !part.equals(".") && !part.equals("..") && !part.equals(".git");
    }

    private static ResponseStatusException invalidGithub() {
        return PersonalWorkbenchService.bad("请提供公开 GitHub 仓库的 HTTPS 链接，或仓库中的清单文件链接");
    }

    private Reply get(String url, String accept, String credential) throws IOException, InterruptedException {
        var request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(8))
                .header("Accept", accept).header("User-Agent", "Chat2Flow").GET();
        if (!credential.isEmpty()) request.header("Authorization", "Bearer " + credential);
        var reply = http.send(request.build(), HttpResponse.BodyHandlers.ofInputStream());
        try (var body = reply.body()) {
            if (reply.statusCode() != 200) return new Reply(reply.statusCode(), "");
            if (reply.headers().firstValueAsLong("Content-Length").orElse(0) > LIMIT) throw tooLarge();
            byte[] bytes = body.readNBytes(LIMIT + 1);
            if (bytes.length > LIMIT) throw tooLarge();
            return new Reply(reply.statusCode(), new String(bytes, StandardCharsets.UTF_8));
        }
    }

    private static ResponseStatusException tooLarge() {
        return new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "GitHub 清单超过 512 KiB，请选择较小的文本文件");
    }

    private static String encodePath(String path) {
        return Arrays.stream(path.split("/")).map(PersonalWorkbenchSources::encode).collect(Collectors.joining("/"));
    }

    private static String encode(String text) {
        return URLEncoder.encode(text, StandardCharsets.UTF_8).replace("+", "%20");
    }
}
