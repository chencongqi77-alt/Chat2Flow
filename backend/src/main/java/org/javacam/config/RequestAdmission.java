package org.javacam.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.util.ServletRequestPathUtils;

@Component
@ConditionalOnProperty(name="CHAT2FLOW_ADMISSION", havingValue="true")
class RequestAdmission implements HandlerInterceptor, WebMvcConfigurer {
    private final UsageBudget budget;
    private final long models, tasks, uploadBytes, reserveBytes;
    private final Path storage;

    RequestAdmission(UsageBudget budget, @Value("${USER_DAILY_MODEL_REQUESTS:250}") long models,
                     @Value("${USER_DAILY_TASKS:100}") long tasks, @Value("${USER_DAILY_UPLOAD_MIB:512}") long uploads,
                     @Value("${STORAGE_RESERVE_MIB:1024}") long reserve, @Value("${javacam.data-dir:/data}") String root) {
        this.budget=budget; this.models=models; this.tasks=tasks; this.uploadBytes=uploads*1048576L;
        this.reserveBytes=reserve*1048576L; this.storage=Path.of(root);
    }
    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this).addPathPatterns("/api/**").order(20);
    }
    @Override public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object handler) throws IOException {
        if (!"POST".equals(req.getMethod()) || req.getUserPrincipal()==null) return true;
        String path=ServletRequestPathUtils.getParsedRequestPath(req).pathWithinApplication().value();
        boolean work=path.equals("/api/papers/read") || path.equals("/api/jobs") || path.startsWith("/api/jobs/")
                || path.startsWith("/api/personal-workbenches");
        if (!work || path.endsWith("/reading-history")) return true;
        String user=req.getUserPrincipal().getName();
        boolean upload=path.equals("/api/jobs") || (req.getContentType()!=null && req.getContentType().startsWith("multipart/"));
        if (upload) {
            long size=req.getContentLengthLong();
            if (size<0) throw new ResponseStatusException(HttpStatus.LENGTH_REQUIRED);
            if (Files.getFileStore(storage).getUsableSpace()-size < reserveBytes)
                throw new ResponseStatusException(HttpStatus.INSUFFICIENT_STORAGE,"工作区可用空间不足");
        }
        budget.admit(user, upload ? req.getContentLengthLong() : 0, uploadBytes, tasks, models, !upload);
        return true;
    }
}
