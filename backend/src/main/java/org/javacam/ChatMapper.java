package org.javacam;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
interface ChatMapper {
    record Summary(String id, String title, Instant createdAt, Instant updatedAt) {}
    record Chat(long seq, String id, String version, String title, Instant createdAt, Instant updatedAt) {}
    record Turn(long seq, String id, String hash, String prompt, String skill, String sectionIds, String status,
                String answer, String sources, String error, Instant createdAt, Instant finishedAt) {}
    record ImageInfo(long turn, String id, String name, String mimeType) {}
    record ImageFile(String name, String mimeType, byte[] bytes) {}
    record Task(long seq, long chat, String job, String version) {}

    String OWNER = " FROM survey_chat WHERE username=#{user} AND job_id=#{job}";
    String CHAT = "SELECT seq,id,document_version,title,created_at,updated_at" + OWNER + " AND id=#{id}";
    String TURN = "seq,id,request_hash,prompt,skill,section_ids,status,answer,sources,failure,created_at,finished_at";

    @Select("SELECT id,title,created_at,updated_at" + OWNER + " ORDER BY updated_at DESC,seq DESC")
    List<Summary> list(String user, String job);

    @Select(CHAT)
    Chat chat(String user, String job, String id);

    @Select(CHAT + " FOR UPDATE")
    Chat lock(String user, String job, String id);

    @Insert("""
        INSERT INTO survey_chat(username,job_id,id,document_version,title) VALUES(#{user},#{job},#{id},#{version},#{title})
        ON DUPLICATE KEY UPDATE id=id
        """)
    void create(String user, String job, String id, String version, String title);

    @Update("UPDATE survey_chat SET updated_at=CURRENT_TIMESTAMP(6) WHERE seq=#{chat}")
    void touch(long chat);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE chat_seq=#{chat} ORDER BY seq")
    List<Turn> turns(long chat);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE chat_seq=#{chat} AND id=#{id}")
    Turn turn(long chat, String id);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE seq=#{seq}")
    Turn bySequence(long seq);

    @Select("SELECT COUNT(*) FROM survey_chat_turn WHERE chat_seq=#{chat} AND status IN ('queued','running')")
    int active(long chat);

    @Insert("""
        INSERT INTO survey_chat_turn(chat_seq,id,request_hash,prompt,skill,section_ids,status)
        VALUES(#{chat},#{id},#{hash},#{prompt},#{skill},#{sections},'queued')
        """)
    void append(long chat, String id, String hash, String prompt, String skill, String sections);

    @Insert("""
        INSERT INTO survey_chat_image(id,turn_seq,position_in_turn,name,mime_type,image)
        VALUES(#{id},#{turn},#{position},#{name},#{mime},#{bytes})
        """)
    void image(String id, long turn, int position, String name, String mime, byte[] bytes);

    @Select("""
        SELECT i.turn_seq,i.id,i.name,i.mime_type FROM survey_chat_image i JOIN survey_chat_turn t ON t.seq=i.turn_seq
        WHERE t.chat_seq=#{chat} ORDER BY i.turn_seq,i.position_in_turn
        """)
    List<ImageInfo> images(long chat);

    @Select("""
        SELECT i.name,i.mime_type,i.image FROM survey_chat_image i
        JOIN survey_chat_turn t ON t.seq=i.turn_seq JOIN survey_chat c ON c.seq=t.chat_seq
        WHERE c.username=#{user} AND c.job_id=#{job} AND c.id=#{chat} AND i.id=#{image}
        """)
    ImageFile download(String user, String job, String chat, String image);

    @Select("SELECT name,mime_type,image FROM survey_chat_image WHERE turn_seq=#{turn} ORDER BY position_in_turn LIMIT #{limit}")
    List<ImageFile> files(long turn, int limit);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE chat_seq=#{chat} AND seq < #{seq} AND status='ready' ORDER BY seq DESC LIMIT 6")
    List<Turn> history(long chat, long seq);

    // The lease outlasts the worker HTTP deadline. Only the holder may publish a reply.
    String ELIGIBLE = "(status='queued' OR (status='running' AND leased_at < NOW() - INTERVAL 9 MINUTE))";
    @Select("SELECT t.seq,t.chat_seq,c.job_id,c.document_version FROM survey_chat_turn t JOIN survey_chat c ON c.seq=t.chat_seq " +
            "WHERE " + ELIGIBLE + " ORDER BY t.seq LIMIT 1")
    Task next();

    @Update("UPDATE survey_chat_turn SET status='running',lease_token=#{lease},leased_at=NOW() WHERE seq=#{seq} AND " + ELIGIBLE)
    int claim(long seq, String lease);

    @Update("UPDATE survey_chat_turn SET status='queued',lease_token=NULL,leased_at=NULL WHERE seq=#{seq} AND lease_token=#{lease}")
    void release(long seq, String lease);

    @Update("""
        UPDATE survey_chat_turn SET status=#{status},answer=#{answer},sources=#{sources},failure=#{failure},
        finished_at=CURRENT_TIMESTAMP(6),lease_token=NULL,leased_at=NULL WHERE seq=#{seq} AND lease_token=#{lease}
        """)
    int finish(long seq, String lease, String status, String answer, String sources, String failure);
}
