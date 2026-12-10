package org.javacam.chat;

import org.javacam.common.AccountApi;
import java.io.IOException;
import java.security.Principal;
import java.util.Map;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;

@AccountApi
@RequestMapping("/api/jobs/{job}/chats")
class ChatController {
    private final ChatService chats;
    private final ObjectMapper json;
    ChatController(ChatService chats, ObjectMapper json) { this.chats = chats; this.json = json; }

    @GetMapping
    ResponseEntity<?> list(Principal user, @PathVariable String job) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Map.of("chats", chats.list(user.getName(), job)));
    }

    @GetMapping("/{id}")
    ResponseEntity<?> detail(Principal user, @PathVariable String job, @PathVariable UUID id) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(chats.detail(user.getName(), job, id));
    }

    record ChatName(String title) {}

    @PatchMapping(path="/{id}", consumes=MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<ChatName> rename(Principal user, @PathVariable String job, @PathVariable UUID id,
                                    @RequestBody ChatName name) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(new ChatName(chats.rename(user.getName(), job, id, name.title())));
    }

    @GetMapping("/{id}/status")
    ResponseEntity<?> status(Principal user, @PathVariable String job, @PathVariable UUID id) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(chats.status(user.getName(), job, id));
    }

    @GetMapping("/{id}/messages")
    ResponseEntity<?> page(Principal user, @PathVariable String job, @PathVariable UUID id,
                           @RequestParam(required=false) Long after, @RequestParam(required=false) Long before,
                           @RequestParam(defaultValue="25") int limit) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(chats.page(user.getName(), job, id, after, before, limit));
    }

    @GetMapping("/{id}/attachments/{image}")
    ResponseEntity<byte[]> image(Principal user, @PathVariable String job, @PathVariable UUID id, @PathVariable UUID image) {
        var file = chats.image(user.getName(), job, id, image);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Content-Type-Options", "nosniff")
                .contentType(MediaType.parseMediaType(file.mimeType())).body(file.bytes());
    }

    @PostMapping("/messages")
    ResponseEntity<?> send(Principal user, @PathVariable String job, HttpServletRequest request,
                           @RequestParam(defaultValue="false") boolean incremental) throws IOException {
        String type = request.getContentType();
        if (type == null || !MediaType.APPLICATION_JSON_VALUE.equalsIgnoreCase(type.split(";", 2)[0].trim()))
            throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "请使用 JSON 提交消息");
        if (request.getContentLengthLong() > ChatInput.MAX_BODY) throw tooLarge();
        byte[] body = request.getInputStream().readNBytes(ChatInput.MAX_BODY + 1);
        if (body.length > ChatInput.MAX_BODY) throw tooLarge();
        ChatInput input;
        try {
            input = json.readerFor(ChatInput.class).with(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
                    DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readValue(body);
        } catch (JacksonException e) { throw ChatInput.bad("消息格式有误，请检查附件和请求编号"); }
        if (input == null) throw ChatInput.bad("请输入消息");
        var detail = chats.send(user.getName(), job, (String) request.getSession().getAttribute("uploadOwner"), input, incremental);
        return ResponseEntity.status(detail.pending() ? 202 : 200).cacheControl(CacheControl.noStore()).body(detail);
    }

    private ResponseStatusException tooLarge() {
        return new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "消息过大，每张图片最多 2 MiB");
    }
}
