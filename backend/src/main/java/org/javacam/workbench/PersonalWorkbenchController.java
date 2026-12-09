package org.javacam.workbench;

import org.javacam.common.AccountApi;
import java.io.IOException;
import java.security.Principal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;

@AccountApi
@RequestMapping("/api/personal-workbenches")
class PersonalWorkbenchController {
    private final PersonalWorkbenchService workbenches;
    private final ObjectMapper json;

    PersonalWorkbenchController(PersonalWorkbenchService workbenches, ObjectMapper json) {
        this.workbenches = workbenches;
        this.json = json;
    }

    @GetMapping
    ResponseEntity<?> list(Principal user) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(workbenches.list(user.getName()));
    }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<?> create(Principal user, HttpServletRequest request) throws IOException {
        int maxBody = 6 * PersonalWorkbenchService.MAX_SOURCE_BYTES + 8192;
        if (request.getContentLengthLong() > maxBody) throw tooLarge();
        byte[] body = request.getInputStream().readNBytes(maxBody + 1);
        if (body.length > maxBody) throw tooLarge();
        PersonalWorkbenchService.Input input;
        try {
            input = json.readerFor(PersonalWorkbenchService.Input.class).with(
                    DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
                    DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readValue(body);
        } catch (JacksonException e) {
            throw PersonalWorkbenchService.bad("工作台来源的格式有误");
        }
        return created(user, input, List.of());
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ResponseEntity<?> createWithRequirements(Principal user,
            @RequestParam(required = false) String url, @RequestParam(required = false) String title,
            @RequestParam(required = false) String description, @RequestParam(required = false) String instructions,
            @RequestParam(required = false) List<MultipartFile> attachments) throws IOException {
        var input = new PersonalWorkbenchService.Input(url, title, instructions, null, null, description);
        return created(user, input, attachments == null ? List.of() : attachments);
    }

    private ResponseEntity<?> created(Principal user, PersonalWorkbenchService.Input input, List<MultipartFile> attachments)
            throws IOException {
        return ResponseEntity.status(HttpStatus.CREATED).cacheControl(CacheControl.noStore())
                .body(workbenches.create(user.getName(), input, attachments));
    }

    @GetMapping("/{id}")
    ResponseEntity<?> detail(Principal user, @PathVariable UUID id) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(workbenches.detail(user.getName(), id));
    }

    @PostMapping("/{id}/organize")
    ResponseEntity<?> organize(Principal user, @PathVariable UUID id) {
        String status = workbenches.organize(user.getName(), id);
        return ResponseEntity.accepted().cacheControl(CacheControl.noStore()).body(Map.of("organization", status));
    }

    @PostMapping(value = "/{id}/plan", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<?> confirmPlan(Principal user, @PathVariable UUID id, @RequestBody PersonalWorkbenchService.PlanChoice input) {
        String status = workbenches.confirmPlan(user.getName(), id, input);
        return ResponseEntity.accepted().cacheControl(CacheControl.noStore()).body(Map.of("organization", status));
    }

    @PatchMapping(value = "/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Void> edit(Principal user, @PathVariable UUID id, @RequestBody PersonalWorkbenchService.Edit input) {
        workbenches.edit(user.getName(), id, input);
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @GetMapping("/{id}/papers/{paperId}/preview")
    ResponseEntity<?> preview(Principal user, @PathVariable UUID id, @PathVariable String paperId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(workbenches.preview(user.getName(), id, paperId));
    }

    @DeleteMapping("/{id}")
    ResponseEntity<Void> delete(Principal user, @PathVariable UUID id) {
        workbenches.delete(user.getName(), id);
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    private static ResponseStatusException tooLarge() {
        return new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "工作台资料过大，请选择 512 KiB 以内的文本文件");
    }
}
