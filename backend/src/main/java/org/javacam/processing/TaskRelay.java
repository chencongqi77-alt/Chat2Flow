package org.javacam.processing;

import com.rabbitmq.client.*;
import jakarta.annotation.PreDestroy;
import java.nio.file.Files;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.javacam.document.LibraryFiles;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
@ConditionalOnProperty(name="JAVACAM_TASK_TRANSPORT",havingValue="rabbit")
class TaskRelay {
    private static final String PREFIX="chat2flow.v1.";
    private final TaskCoordinator tasks;
    private final ConnectionFactory factory = new ConnectionFactory();
    private final ObjectMapper json;
    private final LibraryFiles files;
    private final TaskPublicationVerifier publications;
    private final AtomicBoolean returned = new AtomicBoolean();
    private Connection connection;
    private Channel channel;
    private long nextConnect;
    private int backoff = 1;
    private volatile boolean stopping;
    private Thread thread;
    private record Result(Channel origin, Delivery delivery) {}
    private final ConcurrentLinkedQueue<Result> results=new ConcurrentLinkedQueue<>();

    TaskRelay(TaskCoordinator tasks,ObjectMapper json,LibraryFiles files, @Value("${RABBITMQ_HOST:localhost}") String host,
              @Value("${RABBITMQ_PORT:5672}") int port,@Value("${RABBITMQ_USER}") String user,
              @Value("${RABBITMQ_PASSWORD}") String password) {
        this.tasks=tasks; this.json=json; this.files=files; this.publications=new TaskPublicationVerifier(files,json);
        factory.setHost(host); factory.setPort(port); factory.setUsername(user); factory.setPassword(password);
        factory.setConnectionTimeout(3000); factory.setHandshakeTimeout(5000);
        factory.setRequestedHeartbeat(30); factory.setAutomaticRecoveryEnabled(false);
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        thread=Thread.ofPlatform().daemon().name("document-task-relay").start(()->{
            while (!stopping) {
                relay();
                try { tasks.awaitWork(); }
                catch (InterruptedException ex) { Thread.currentThread().interrupt(); return; }
            }
        });
    }

    void relay() {
        if (System.nanoTime()<nextConnect) return;
        try {
            if (channel==null || !channel.isOpen()) connect();
            for (int i=0;i<32;i++) {
                var result=results.poll();
                if (result==null) break;
                if (result.origin()!=channel) continue;
                var delivery=result.delivery();
                long tag=delivery.getEnvelope().getDeliveryTag();
                try {
                    if (delivery.getBody().length>4096) throw new IllegalArgumentException("Oversize event");
                    tasks.receive(publications.verify(json.readTree(delivery.getBody())));
                } catch (tools.jackson.core.JacksonException | IllegalArgumentException | EmptyResultDataAccessException malformed) {
                    channel.basicReject(tag,false);
                    continue;
                }
                channel.basicAck(tag,false);
            }
            for (var row:tasks.pending()) {
                String payload=row.get("payload").toString(), route=row.get("route").toString();
                long outboxId=((Number)row.get("id")).longValue();
                if (route.equals("parse") && !Files.isRegularFile(files.workspace()
                        .resolve(json.readTree(payload).path("documentId").asString()).resolve("job.json"))) {
                    tasks.deferPublication(outboxId);
                    continue;
                }
                returned.set(false);
                channel.basicPublish("",PREFIX+route,true,MessageProperties.PERSISTENT_TEXT_PLAIN,
                        payload.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                channel.waitForConfirmsOrDie(5000);
                if (returned.get()) throw new java.io.IOException("Unroutable task");
                tasks.confirmed(outboxId);
            }
            backoff=1;
        } catch(Exception error) {
            LoggerFactory.getLogger(getClass()).warn("Task relay unavailable ({})", error.getClass().getSimpleName());
            disconnect();
            nextConnect=System.nanoTime()+backoff*1_000_000_000L;
            backoff=Math.min(30,backoff*2);
        }
    }

    private void connect() throws Exception {
        disconnect();
        connection=factory.newConnection("chat2flow-business");
        channel=connection.createChannel();
        channel.queueDeclare(PREFIX+"dead",true,false,false,null);
        var args=Map.<String,Object>of("x-dead-letter-exchange","","x-dead-letter-routing-key",PREFIX+"dead");
        for (var name:java.util.List.of("parse","survey-map","evolution","summary","results"))
            channel.queueDeclare(PREFIX+name,true,false,false,args);
        channel.addReturnListener((ReturnCallback)message->returned.set(true));
        channel.confirmSelect();
        Channel origin=channel;
        channel.basicQos(16);
        channel.basicConsume(PREFIX+"results",false,(tag,delivery)->{
            results.offer(new Result(origin,delivery));
            tasks.wakeRelay();
        },tag->origin.abort());
    }

    private void disconnect() {
        if (connection!=null) connection.abort();
        connection=null; channel=null;
        results.clear();
    }

    @PreDestroy
    void close() throws InterruptedException {
        stopping=true;
        tasks.wakeRelay();
        if (thread!=null) thread.join();
        disconnect();
    }
}
