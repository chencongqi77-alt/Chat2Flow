package org.javacam;

import java.util.*;
import org.springframework.http.server.PathContainer;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.ServletRequestPathUtils;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.*;

@Configuration
class JobAccess implements WebMvcConfigurer, HandlerInterceptor {
    private final JobMapper db;
    JobAccess(JobMapper db) { this.db = db; }

    static String ownerForUpload(HttpServletRequest request) {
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

    Set<String> hidden(HttpServletRequest request) {
        Set<String> ids = new HashSet<>();
        for (var row : db.privateJobs()) if (!permits(request,row.get("owner"))) ids.add(row.get("id"));
        return ids;
    }

    // Bind this particular guest upload when its reader first saves private work.
    void claimForAccount(String job, String username, String guest) {
        String owner = "user:" + username;
        if (guest != null) db.claimGuestUpload(job, guest, owner);
        String actual = db.owner(job);
        if (actual != null && !actual.equals(owner))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "阅读任务不存在");
    }

    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this).addPathPatterns("/api/jobs/**","/api/references","/api/references/groups","/api/reading-records/**");
    }

    @Override public boolean preHandle(HttpServletRequest req,HttpServletResponse res,Object handler) {
        var parts = ServletRequestPathUtils.getParsedRequestPath(req).pathWithinApplication().elements().stream()
                .filter(PathContainer.PathSegment.class::isInstance).map(PathContainer.PathSegment.class::cast)
                .map(PathContainer.PathSegment::valueToMatch).toList();
        String id = null;
        if (parts.size() >= 3 && Set.of("jobs","reading-records").contains(parts.get(1)))
            id = parts.get(2);
        else if (parts.size() >= 2 && "references".equals(parts.get(1)))
            id = req.getParameter("jobId");
        if (id != null && !permits(req,db.owner(id))) { res.setStatus(404); return false; }
        return true;
    }
}
