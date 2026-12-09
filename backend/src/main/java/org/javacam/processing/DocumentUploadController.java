package org.javacam.processing;

import java.io.IOException;
import java.util.Map;
import jakarta.servlet.http.HttpServletRequest;
import org.javacam.config.LocalRequest;
import org.javacam.document.JobAccess;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
class DocumentUploadController {
    private final ManagedUpload uploads;
    private final int frontendPort;

    DocumentUploadController(ManagedUpload uploads, @Value("${FRONTEND_PORT:5173}") int frontendPort) {
        this.uploads = uploads;
        this.frontendPort = frontendPort;
    }

    @PostMapping("/api/jobs")
    ResponseEntity<?> create(HttpServletRequest request) throws IOException {
        if (!LocalRequest.localAccess(request, frontendPort)) return error(403, "请从本地阅读台访问");
        long length = request.getContentLengthLong();
        if (length < 5 || length > ManagedUpload.MAX_PDF_BYTES)
            return error(length < 0 ? 411 : length < 5 ? 400 : 413, "请选择 200 MiB 以内的有效 PDF");
        if (!"application/pdf".equalsIgnoreCase(request.getContentType())) return error(415, "请以 application/pdf 上传 PDF");
        try {
            var job = uploads.create(request.getInputStream(), length, request.getParameter("filename"), JobAccess.ownerForUpload(request));
            return ResponseEntity.accepted().cacheControl(CacheControl.noStore()).body(job);
        } catch (ResponseStatusException failure) {
            return error(failure.getStatusCode().value(), failure.getReason());
        }
    }

    private ResponseEntity<?> error(int status, String error) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(Map.of("error", error));
    }
}
