package org.javacam.chat;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

record ChatInput(UUID chatId, UUID requestId, String text, String skill, List<String> sectionIds, List<Upload> images, String initialTitle) {
    record Upload(String name, String mimeType, String data) {}
    record Image(String name, String mimeType, byte[] bytes) {}
    record Checked(String text, String skill, List<String> sections, List<Image> images, String hash) {}
    static final int MAX_IMAGE = 2 * 1024 * 1024;
    static final int MAX_BODY = 2 * ((MAX_IMAGE + 2) / 3 * 4) + 64 * 1024;
    static final int MAX_TITLE = 60;

    static String checkedTitle(String value) {
        String title = value == null ? "" : value.replaceAll("(?U)\\s+", " ").strip();
        if (title.isEmpty() || title.codePointCount(0, title.length()) > MAX_TITLE ||
                title.codePoints().anyMatch(Character::isISOControl))
            throw bad("对话名称须为 1 至 60 个字符");
        return title;
    }

    Checked check(ObjectMapper json) {
        String prompt = text == null ? "" : text.strip();
        var sections = sectionIds == null ? List.<String>of() : sectionIds;
        var uploads = images == null ? List.<Upload>of() : images;
        if (requestId == null || prompt.length() > 4000 || skill != null && !skill.equals("brief"))
            throw bad("请提供请求编号、有效的技能和最多 4000 字的消息");
        if (sections.size() > 4 || sections.stream().anyMatch(id -> id == null || id.isBlank() || id.length() > 128)
                || new HashSet<>(sections).size() != sections.size())
            throw bad("每条消息最多可引用四个不同章节");
        if (uploads.size() > 2) throw bad("每条消息最多可添加两张图片");
        if (prompt.isEmpty() && sections.isEmpty() && uploads.isEmpty() && skill == null)
            throw bad("请输入消息或添加章节、图片或技能");
        List<Image> files = uploads.stream().map(ChatInput::image).toList();
        // Include normalized fields and file contents so HTTP retries cannot silently change a saved turn.
        List<?> fingerprints = files.stream().map(i -> List.of(i.name(),i.mimeType(),sha256(i.bytes()))).toList();
        String hash = sha256(json.writeValueAsBytes(Arrays.asList(prompt, skill, sections, fingerprints)));
        return new Checked(prompt, skill, sections, files, hash);
    }

    static ResponseStatusException bad(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }

    private static String sha256(byte[] bytes) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    private static Image image(Upload upload) {
        if (upload == null || upload.name() == null || upload.name().isBlank() || upload.name().length() > 160 ||
                upload.name().contains("/") || upload.name().contains("\\") || upload.name().chars().anyMatch(Character::isISOControl))
            throw bad("图片文件名无效");
        if (!"image/png".equals(upload.mimeType()) && !"image/jpeg".equals(upload.mimeType()))
            throw bad("仅支持 PNG 或 JPEG 图片");
        if (upload.data() == null || upload.data().length() > (MAX_IMAGE + 2) / 3 * 4)
            throw bad("单张图片最多 2 MiB");
        byte[] bytes;
        try { bytes = Base64.getDecoder().decode(upload.data()); }
        catch (IllegalArgumentException e) { throw bad("图片编码无效"); }
        if (bytes.length == 0 || bytes.length > MAX_IMAGE) throw bad("图片为空或超过 2 MiB");
        try (var stream = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes))) {
            var readers = ImageIO.getImageReaders(stream);
            if (!readers.hasNext()) throw bad("无法读取图片");
            var reader = readers.next();
            try {
                reader.setInput(stream, true, true);
                String expected = upload.mimeType().equals("image/png") ? "PNG" : "JPEG";
                if (!expected.equalsIgnoreCase(reader.getFormatName())) throw bad("图片格式与声明不符");
                long width = reader.getWidth(0), height = reader.getHeight(0);
                if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 12_000_000)
                    throw bad("图片分辨率过高，请缩小图片后重试");
                BufferedImage decoded = reader.read(0);
                decoded.flush();
            } finally {
                reader.dispose();
            }
        } catch (IOException | IllegalArgumentException e) { throw bad("图片文件不完整或无法解码"); }
        return new Image(upload.name().strip(), upload.mimeType(), bytes);
    }
}
