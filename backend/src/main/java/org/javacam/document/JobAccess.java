package org.javacam.document;

import org.javacam.catalog.CatalogSource;

import java.util.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import org.springframework.http.server.PathContainer;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.ServletRequestPathUtils;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.*;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

@Configuration
public class JobAccess implements WebMvcConfigurer, HandlerInterceptor {
    public static final String REFERENCE_JOB = "chat2flow.reference-job";
    public static final String RETIRED_JOB = "chat2flow.retired-catalog-job";
    public static final String RETIRED_MESSAGE = "这篇综述已从公共馆藏下架。个人阅读记录仍保存在个人中心。";
    private final JobMapper db;
    private final CatalogSource catalog;
    private final LibraryFiles files;
    private final ObjectMapper json;
    JobAccess(JobMapper db, CatalogSource catalog, LibraryFiles files, ObjectMapper json) {
        this.db = db; this.catalog = catalog; this.files = files; this.json = json;
    }

    public static String ownerForUpload(HttpServletRequest request) {
        if (request.getUserPrincipal() == null)
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "请先登录");
        return "user:"+request.getUserPrincipal().getName();
    }

    private boolean permits(HttpServletRequest request,String owner) {
        if (owner == null) return true;
        var user = request.getUserPrincipal();
        var session = request.getSession(false);
        return user != null && owner.equals("user:"+user.getName()) ||
                session != null && owner.equals(session.getAttribute("uploadOwner"));
    }

    public record Visibility(Set<String> hidden, Set<String> owned, LibraryFiles files) {
        public boolean visible(String job, boolean retired) {
            return LibraryFiles.isJobId(job) && !hidden.contains(job) && (owned.contains(job) || (!retired && !sealed(files, job)));
        }
    }

    public Visibility visibility(HttpServletRequest request) {
        Set<String> hidden = new HashSet<>();
        Set<String> owned = new HashSet<>();
        for (var row : db.privateJobs()) {
            if (permits(request, row.get("owner"))) owned.add(row.get("id"));
            else hidden.add(row.get("id"));
        }
        return new Visibility(hidden, owned, files);
    }

    // Bind this particular guest upload when its reader first saves private work.
    public void claimForAccount(String job, String username, String guest) {
        String owner = "user:" + username;
        if (guest != null) db.claimGuestUpload(job, guest, owner);
        String actual = db.owner(job);
        if (actual != null && !actual.equals(owner))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "阅读任务不存在");
    }

    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this).addPathPatterns("/api/jobs/**","/api/papers/read","/api/references","/api/references/groups","/api/reading-records/**");
    }

    private static boolean sealed(LibraryFiles files, String id) {
        return !Files.notExists(files.workspace().resolve(id).resolve("originals"), LinkOption.NOFOLLOW_LINKS);
    }

    private String recordedPaper(String id) {
        var folder = files.workspace.resolve(id);
        var metadata = folder.resolve("job.json");
        if (Files.isSymbolicLink(folder) || !Files.isRegularFile(metadata, LinkOption.NOFOLLOW_LINKS)) return null;
        try {
            var job = json.readTree(metadata.toFile());
            return id.equals(job.path("id").asString("").trim()) ? job.path("paper_id").asString("").trim() : null;
        } catch (JacksonException unreadable) {
            return null;
        }
    }

    public boolean retiredPaper(String paperId) {
        return paperId != null && !paperId.isBlank() && !catalog.containsPaper(paperId);
    }

    @Override public boolean preHandle(HttpServletRequest req,HttpServletResponse res,Object handler) throws IOException {
        var parts = ServletRequestPathUtils.getParsedRequestPath(req).pathWithinApplication().elements().stream()
                .filter(PathContainer.PathSegment.class::isInstance).map(PathContainer.PathSegment.class::cast)
                .map(PathContainer.PathSegment::valueToMatch).toList();
        String section = parts.size() >= 2 ? parts.get(1) : "";
        var path = ServletRequestPathUtils.getParsedRequestPath(req).pathWithinApplication();
        // Only an asset basename may need URL encoding. Keep routing and authorization in agreement.
        boolean asset = parts.size() == 5 && section.equals("jobs") && parts.get(3).equals("assets");
        String canonical = "/" + String.join("/", parts);
        if (asset) {
            String name = parts.getLast();
            if (name.contains("/") || name.contains("\\") || name.equals(".") || name.equals("..")) {
                res.setStatus(400); return false;
            }
            canonical = "/" + String.join("/", parts.subList(0, 4)) + "/" + path.elements().getLast().value();
        }
        if (!path.value().equals(canonical)) { res.setStatus(400); return false; }
        String id = null;
        if (parts.size() >= 3 && (section.equals("jobs") || section.equals("reading-records")))
            id = parts.get(2);
        else if (section.equals("references")) {
            var values = req.getParameterValues("jobId");
            if (req.getParameterMap().keySet().stream().anyMatch(name -> name.startsWith("jobId["))
                    || values != null && (values.length != 1 || !LibraryFiles.isJobId(values[0]))) {
                res.setStatus(400); return false;
            }
            if (values != null) {
                id = values[0];
                req.setAttribute(REFERENCE_JOB, id);
            }
        }
        if (id == null || parts.equals(List.of("api", "reading-records", "notebooks"))) return true;
        if (!LibraryFiles.isJobId(id)) { res.setStatus(400); return false; }
        var scope = db.scope(id);
        String owner = scope == null ? null : scope.owner();
        if (!permits(req,owner) || owner == null && sealed(files,id)) { res.setStatus(404); return false; }
        if (owner != null) return true;
        String paperId = scope == null ? null : scope.paperId();
        if (paperId == null || paperId.isBlank()) paperId = recordedPaper(id);
        if (!retiredPaper(paperId)) return true;
        if (section.equals("reading-records") && "GET".equals(req.getMethod())) {
            req.setAttribute(RETIRED_JOB, true);
            return true;
        }
        res.setStatus(HttpStatus.GONE.value());
        res.setContentType("application/json");
        res.setCharacterEncoding(StandardCharsets.UTF_8.name());
        res.setHeader("Cache-Control","no-store");
        json.writeValue(res.getOutputStream(),Map.of("error", RETIRED_MESSAGE));
        return false;
    }
}
