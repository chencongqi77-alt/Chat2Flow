package org.javacam.workbench;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

final class PersonalWorkbenchAttachments {
    private static final int MAX_FILES = 8;
    private static final long MAX_FILE_BYTES = 8L * 1024 * 1024;
    private static final long MAX_TOTAL_BYTES = 24L * 1024 * 1024;
    private static final String BINARY = "application/octet-stream";
    private static final Map<String, String> KNOWN_TYPES = Map.ofEntries(
            Map.entry("md", "text/markdown"), Map.entry("markdown", "text/markdown"),
            Map.entry("txt", "text/plain"), Map.entry("csv", "text/csv"),
            Map.entry("tsv", "text/tab-separated-values"), Map.entry("json", "application/json"),
            Map.entry("pdf", "application/pdf"),
            Map.entry("jpg", "image/jpeg"), Map.entry("jpeg", "image/jpeg"), Map.entry("png", "image/png"),
            Map.entry("gif", "image/gif"), Map.entry("webp", "image/webp"), Map.entry("bmp", "image/bmp"),
            Map.entry("tif", "image/tiff"), Map.entry("tiff", "image/tiff"), Map.entry("svg", "image/svg+xml"),
            Map.entry("heic", "image/heic"), Map.entry("heif", "image/heif"), Map.entry("avif", "image/avif"),
            Map.entry("doc", "application/msword"), Map.entry("xls", "application/vnd.ms-excel"),
            Map.entry("ppt", "application/vnd.ms-powerpoint"), Map.entry("rtf", "application/rtf"),
            Map.entry("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            Map.entry("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            Map.entry("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
            Map.entry("odt", "application/vnd.oasis.opendocument.text"),
            Map.entry("ods", "application/vnd.oasis.opendocument.spreadsheet"),
            Map.entry("odp", "application/vnd.oasis.opendocument.presentation"));

    record File(PersonalWorkbenchMapper.Attachment metadata, byte[] bytes) {
        PersonalWorkbenchMap.TextSource textSource() {
            String type = metadata.type();
            if (bytes.length > PersonalWorkbenchService.MAX_SOURCE_BYTES ||
                    !(type.equals("text/plain") || type.equals("text/markdown") || type.equals("text/csv"))) return null;
            try {
                String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
                return new PersonalWorkbenchMap.TextSource(metadata.name(), text);
            } catch (CharacterCodingException ignored) {
                return null;
            }
        }
    }

    static List<File> receive(List<MultipartFile> uploads) throws IOException {
        if (uploads.size() > MAX_FILES) throw PersonalWorkbenchService.bad("每个工作台最多添加 8 个附件");
        var files = new ArrayList<File>(uploads.size());
        long total = 0;
        for (MultipartFile upload : uploads) {
            long size = upload.getSize();
            if (size > MAX_FILE_BYTES) throw tooLarge("单个附件最多 8 MiB");
            total += size;
            if (total > MAX_TOTAL_BYTES) throw tooLarge("所有附件合计最多 24 MiB");
            if (size == 0) throw PersonalWorkbenchService.bad("附件内容为空");
            String name = upload.getOriginalFilename();
            if (name == null) throw PersonalWorkbenchService.bad("附件缺少文件名");
            name = name.replace('\\', '/');
            name = name.substring(name.lastIndexOf('/') + 1).strip();
            if (name.isEmpty() || name.length() > 160 || name.codePoints().anyMatch(Character::isISOControl))
                throw PersonalWorkbenchService.bad("附件文件名无效或超过 160 个字符");
            int dot = name.lastIndexOf('.');
            String type = dot > 0 ? KNOWN_TYPES.getOrDefault(name.substring(dot + 1).toLowerCase(Locale.ROOT), BINARY)
                    : BINARY;
            var bytes = upload.getBytes();
            if (bytes.length != size) throw PersonalWorkbenchService.bad("附件读取不完整，请重新上传");
            files.add(new File(new PersonalWorkbenchMapper.Attachment(UUID.randomUUID().toString(), name, type, size),
                    bytes));
        }
        return files;
    }

    private static ResponseStatusException tooLarge(String message) {
        return new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, message);
    }

    private PersonalWorkbenchAttachments() {}
}
