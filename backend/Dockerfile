# syntax=docker/dockerfile:1
FROM eclipse-temurin:21-jdk-jammy@sha256:d8f38a1b0dd10ea48bfdd161614157d29ef6154ca86371446dcd54cadcda8faf AS build
WORKDIR /src/backend
COPY .mvn/ .mvn/
COPY maven mvnw pom.xml ./
COPY --from=catalog /index.json /taxonomy.json /src/data/SurveyLibrary/
COPY src/ src/
RUN --mount=type=cache,target=/root/.m2 ./maven -B -DskipTests package

FROM eclipse-temurin:21-jdk-jammy@sha256:d8f38a1b0dd10ea48bfdd161614157d29ef6154ca86371446dcd54cadcda8faf
WORKDIR /app
COPY --from=build /src/backend/target/java-cam.jar /app/chat2flow.jar
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["java","-jar","/app/chat2flow.jar"]
